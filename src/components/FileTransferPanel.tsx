import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Download,
  File,
  Folder,
  FolderPlus,
  HardDrive,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { ConnectTarget, ServerConfig } from '@/types';
import { type RemoteFileEntry, RustDeskAuxSession } from '@/protocol/auxSession';

interface FileTransferPanelProps {
  open: boolean;
  target: ConnectTarget;
  serverConfig: ServerConfig;
  authToken: string;
  clientDisplayName: string;
  password: string;
  onClose: () => void;
}

const UPLOAD_CHUNK_BYTES = 64 * 1024;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function joinRemotePath(base: string, name: string): string {
  if (!base) return name;
  const sep = base.includes('\\') || /^[A-Za-z]:/.test(base) ? '\\' : '/';
  const trimmed = base.endsWith('/') || base.endsWith('\\') ? base.slice(0, -1) : base;
  return `${trimmed}${sep}${name}`;
}

function parentRemotePath(cur: string): string {
  if (!cur || cur === '/' || /^[A-Za-z]:\\?$/.test(cur)) return '';
  const sep = cur.includes('\\') ? '\\' : '/';
  const trimmed = cur.endsWith(sep) ? cur.slice(0, -1) : cur;
  const idx = trimmed.lastIndexOf(sep);
  if (idx <= 0) return sep === '/' ? '/' : '';
  const parent = trimmed.slice(0, idx);
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
}

export const FileTransferPanel: React.FC<FileTransferPanelProps> = ({
  open,
  target,
  serverConfig,
  authToken,
  clientDisplayName,
  password,
  onClose,
}) => {
  const auxRef = useRef<RustDeskAuxSession | null>(null);
  const jobIdRef = useRef(1);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeDownloadRef = useRef<{
    id: number;
    name: string;
    totalSize: number;
    receivedBytes: number;
    chunks: Uint8Array[];
  } | null>(null);

  const [status, setStatus] = useState<'connecting' | 'ready' | 'error'>('connecting');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [currentPath, setCurrentPath] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [entries, setEntries] = useState<RemoteFileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [transferMsg, setTransferMsg] = useState<string | null>(null);
  const [creatingDir, setCreatingDir] = useState(false);
  const [newDirName, setNewDirName] = useState('');

  const loadDir = useCallback((dirPath: string) => {
    setLoading(true);
    setErrorMsg(null);
    auxRef.current?.readDir(dirPath, true);
  }, []);

  useEffect(() => {
    if (!open) {
      auxRef.current?.close();
      auxRef.current = null;
      activeDownloadRef.current = null;
      return;
    }

    setStatus('connecting');
    setErrorMsg(null);
    setTransferMsg(null);
    const aux = new RustDeskAuxSession(
      'file',
      target,
      serverConfig,
      authToken,
      clientDisplayName,
      password,
      {
        onAuthenticated: () => {
          setStatus('ready');
          setLoading(true);
          aux.readDir('', true);
        },
        onError: (err) => {
          setStatus('error');
          setErrorMsg(err);
          setLoading(false);
        },
        onClosed: (reason) => {
          setStatus('error');
          setErrorMsg(reason);
          setLoading(false);
        },
        onFileDir: (id, path, list) => {
          // If this FileDirectory belongs to a download request (id > 0), confirm download start.
          if (id > 0 && activeDownloadRef.current && activeDownloadRef.current.id === id) {
            if (list.length > 0) {
              activeDownloadRef.current.totalSize = list[0].size || 0;
            }
            aux.confirmDownload(id, 0, 0);
            return;
          }
          setCurrentPath(path);
          setPathInput(path);
          const sorted = [...list].sort((a, b) => {
            const aDir = a.entryType <= 3 ? 0 : 1;
            const bDir = b.entryType <= 3 ? 0 : 1;
            if (aDir !== bDir) return aDir - bDir;
            return a.name.localeCompare(b.name);
          });
          setEntries(sorted);
          setLoading(false);
        },
        onFileDigest: (id, fileNum, fileSize) => {
          if (activeDownloadRef.current && activeDownloadRef.current.id === id) {
            activeDownloadRef.current.totalSize = fileSize;
            aux.confirmDownload(id, fileNum, 0);
          }
        },
        onFileBlock: (id, _fileNum, data) => {
          const dl = activeDownloadRef.current;
          if (!dl || dl.id !== id) return;
          dl.chunks.push(new Uint8Array(data));
          dl.receivedBytes += data.length;
          const pct = dl.totalSize > 0 ? Math.min(100, Math.round((dl.receivedBytes / dl.totalSize) * 100)) : 0;
          setTransferMsg(`下载 ${dl.name}: ${formatBytes(dl.receivedBytes)}${dl.totalSize > 0 ? ` / ${formatBytes(dl.totalSize)} (${pct}%)` : ''}`);
        },
        onFileDone: (id) => {
          const dl = activeDownloadRef.current;
          if (dl && dl.id === id) {
            const blob = new Blob(dl.chunks as BlobPart[]);
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = dl.name;
            a.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 5000);
            setTransferMsg(`已下载 ${dl.name} (${formatBytes(dl.receivedBytes)})`);
            activeDownloadRef.current = null;
          } else {
            setTransferMsg('传输完成');
            aux.readDir(currentPath, true);
          }
        },
        onFileError: (id, error) => {
          if (activeDownloadRef.current?.id === id) {
            activeDownloadRef.current = null;
          }
          setErrorMsg(error);
          setTransferMsg(null);
          setLoading(false);
        },
      },
    );
    auxRef.current = aux;
    void aux.start();

    return () => {
      aux.close();
      auxRef.current = null;
    };
  }, [open, target, serverConfig, authToken, clientDisplayName, password]);

  const handleDownload = (entry: RemoteFileEntry) => {
    if (!auxRef.current || activeDownloadRef.current) return;
    const id = jobIdRef.current++;
    const fullPath = joinRemotePath(currentPath, entry.name);
    activeDownloadRef.current = {
      id,
      name: entry.name,
      totalSize: entry.size,
      receivedBytes: 0,
      chunks: [],
    };
    setTransferMsg(`请求下载 ${entry.name}...`);
    auxRef.current.requestDownload(id, fullPath);
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !auxRef.current) return;
    for (const file of Array.from(files)) {
      const id = jobIdRef.current++;
      const remotePath = joinRemotePath(currentPath, file.name);
      setTransferMsg(`上传 ${file.name} (0%)...`);
      auxRef.current.startUpload(id, remotePath, file.name, file.size, Math.floor(file.lastModified / 1000));
      const buf = new Uint8Array(await file.arrayBuffer());
      let blkId = 0;
      for (let off = 0; off < buf.length; off += UPLOAD_CHUNK_BYTES) {
        const slice = buf.subarray(off, Math.min(buf.length, off + UPLOAD_CHUNK_BYTES));
        auxRef.current.sendFileBlock(id, 0, slice, blkId++);
        const pct = Math.round((Math.min(buf.length, off + slice.length) / Math.max(1, buf.length)) * 100);
        setTransferMsg(`上传 ${file.name} (${pct}%)`);
        if (blkId % 8 === 0) {
          await new Promise((r) => window.setTimeout(r, 4));
        }
      }
      auxRef.current.sendFileDone(id, 0);
      setTransferMsg(`已上传 ${file.name} (${formatBytes(file.size)})`);
    }
    window.setTimeout(() => loadDir(currentPath), 300);
  };

  const handleCreateDir = () => {
    const name = newDirName.trim();
    if (!name || !auxRef.current) return;
    const id = jobIdRef.current++;
    auxRef.current.createDir(id, joinRemotePath(currentPath, name));
    setCreatingDir(false);
    setNewDirName('');
    window.setTimeout(() => loadDir(currentPath), 300);
  };

  const handleDelete = (entry: RemoteFileEntry) => {
    if (!auxRef.current) return;
    const isDir = entry.entryType <= 3;
    if (!window.confirm(`确认删除远端${isDir ? '目录' : '文件'} "${entry.name}"？`)) return;
    const id = jobIdRef.current++;
    auxRef.current.removeFile(id, joinRemotePath(currentPath, entry.name), isDir);
    window.setTimeout(() => loadDir(currentPath), 350);
  };

  if (!open) return null;

  return (
    <div
      style={{
        position: 'fixed',
        top: 66,
        right: 16,
        width: 'min(540px, calc(100vw - 32px))',
        height: 'min(580px, calc(100vh - 90px))',
        zIndex: 520,
        borderRadius: 16,
        background: 'rgba(18, 21, 29, 0.96)',
        border: '1px solid rgba(255, 255, 255, 0.14)',
        boxShadow: '0 18px 48px rgba(0, 0, 0, 0.56)',
        backdropFilter: 'blur(16px)',
        display: 'flex',
        flexDirection: 'column',
        color: '#e6eaf2',
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
        }}
      >
        <HardDrive size={15} color="#8ab4f8" />
        <span style={{ fontWeight: 600, fontSize: 13.5 }}>远端文件传输</span>
        <span style={{ fontSize: 11.5, color: '#9aa4b8' }}>
          {status === 'connecting' ? '连接中...' : status === 'ready' ? '已就绪' : '异常'}
        </span>
        <div style={{ flex: 1 }} />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            void handleUploadFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className="gem-chip"
          style={{ height: 26, padding: '0 8px', fontSize: 11.5 }}
          disabled={status !== 'ready'}
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload size={12} />
          <span>上传</span>
        </button>
        <button
          type="button"
          className="gem-chip"
          style={{ height: 26, padding: '0 8px', fontSize: 11.5 }}
          disabled={status !== 'ready'}
          onClick={() => setCreatingDir((v) => !v)}
        >
          <FolderPlus size={12} />
          <span>新建目录</span>
        </button>
        <button
          type="button"
          onClick={onClose}
          style={{
            border: 'none',
            background: 'transparent',
            color: '#cbd5e1',
            cursor: 'pointer',
            display: 'inline-flex',
          }}
        >
          <X size={16} />
        </button>
      </div>

      {/* Path bar */}
      <div
        style={{
          padding: '8px 12px',
          display: 'flex',
          gap: 6,
          alignItems: 'center',
          borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
        }}
      >
        <button
          type="button"
          className="gem-chip"
          style={{ height: 28, padding: '0 8px' }}
          disabled={status !== 'ready'}
          onClick={() => loadDir(parentRemotePath(currentPath))}
          title="上一级目录"
        >
          <ArrowUp size={13} />
        </button>
        <input
          type="text"
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') loadDir(pathInput.trim());
          }}
          placeholder="输入路径后回车"
          style={{
            flex: 1,
            height: 28,
            padding: '0 10px',
            borderRadius: 8,
            border: '1px solid rgba(255, 255, 255, 0.14)',
            background: 'rgba(255, 255, 255, 0.05)',
            color: '#e6eaf2',
            fontSize: 12,
          }}
        />
        <button
          type="button"
          className="gem-chip"
          style={{ height: 28, padding: '0 8px' }}
          disabled={status !== 'ready'}
          onClick={() => loadDir(currentPath)}
          title="刷新"
        >
          <RefreshCw size={13} />
        </button>
      </div>

      {creatingDir && (
        <div style={{ padding: '6px 12px', display: 'flex', gap: 6, background: 'rgba(255,255,255,0.03)' }}>
          <input
            type="text"
            placeholder="新文件夹名称"
            value={newDirName}
            onChange={(e) => setNewDirName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleCreateDir();
            }}
            style={{
              flex: 1,
              height: 26,
              padding: '0 8px',
              borderRadius: 7,
              border: '1px solid rgba(255,255,255,0.16)',
              background: '#11131a',
              color: '#e6eaf2',
              fontSize: 12,
            }}
          />
          <button
            type="button"
            className="btn-primary"
            style={{ height: 26, padding: '0 10px', fontSize: 11.5 }}
            onClick={handleCreateDir}
          >
            创建
          </button>
        </div>
      )}

      {(errorMsg || transferMsg) && (
        <div
          style={{
            padding: '6px 12px',
            fontSize: 11.5,
            color: errorMsg ? '#f28b82' : '#8ab4f8',
            background: 'rgba(255, 255, 255, 0.04)',
            borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
          }}
        >
          {errorMsg || transferMsg}
        </div>
      )}

      {/* File list */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '4px 6px' }}>
        {loading ? (
          <div style={{ padding: 20, textAlign: 'center', fontSize: 12.5, color: '#9aa4b8' }}>
            正在读取目录...
          </div>
        ) : entries.length === 0 ? (
          <div style={{ padding: 20, textAlign: 'center', fontSize: 12.5, color: '#9aa4b8' }}>
            空目录
          </div>
        ) : (
          entries.map((entry) => {
            const isDir = entry.entryType <= 3;
            return (
              <div
                key={`${entry.entryType}-${entry.name}`}
                onDoubleClick={() => {
                  if (isDir) loadDir(joinRemotePath(currentPath, entry.name));
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 8px',
                  borderRadius: 8,
                  fontSize: 12.5,
                  cursor: isDir ? 'pointer' : 'default',
                }}
              >
                {entry.entryType === 3 ? (
                  <HardDrive size={15} color="#8ab4f8" />
                ) : isDir ? (
                  <Folder size={15} color="#fdd663" />
                ) : (
                  <File size={15} color="#9aa4b8" />
                )}
                <span
                  style={{
                    flex: 1,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  onClick={() => {
                    if (isDir) loadDir(joinRemotePath(currentPath, entry.name));
                  }}
                >
                  {entry.name}
                </span>
                {!isDir && (
                  <span style={{ fontSize: 11, color: '#9aa4b8', flexShrink: 0 }}>
                    {formatBytes(entry.size)}
                  </span>
                )}
                {!isDir && (
                  <button
                    type="button"
                    title="下载"
                    onClick={() => handleDownload(entry)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: '#8ab4f8',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      padding: 3,
                    }}
                  >
                    <Download size={13} />
                  </button>
                )}
                {entry.entryType !== 3 && (
                  <button
                    type="button"
                    title="删除"
                    onClick={() => handleDelete(entry)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: '#f28b82',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      padding: 3,
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
