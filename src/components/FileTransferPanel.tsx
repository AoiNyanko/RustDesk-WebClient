import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Download,
  File,
  Folder,
  FolderPlus,
  HardDrive,
  Home,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { ConnectTarget, ServerConfig, WindowsSessionsInfo } from '@/types';
import type { I18nKey } from '@/i18n';
import { type RemoteFileEntry, RustDeskAuxSession } from '@/protocol/auxSession';

interface FileTransferPanelProps {
  t: Record<I18nKey, string>;
  open: boolean;
  target: ConnectTarget;
  serverConfig: ServerConfig;
  authToken: string;
  clientDisplayName: string;
  password: string;
  selectedWindowsSid?: number;
  onClose: () => void;
}

const UPLOAD_CHUNK_BYTES = 64 * 1024;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function joinRemotePath(base: string, name: string, isDrive = false): string {
  if (isDrive || base === '/' && /^[A-Za-z]:\\?$/.test(name)) {
    const clean = name.replace(/[\\/]+$/, '');
    return /^[A-Za-z]:$/.test(clean) ? `${clean}\\` : clean;
  }
  if (!base || base === '/') {
    return /^[A-Za-z]:\\?$/.test(name)
      ? `${name.replace(/[\\/]+$/, '')}\\`
      : base === '/'
        ? `/${name.replace(/^\/+/, '')}`
        : name;
  }
  const sep = base.includes('\\') || /^[A-Za-z]:/.test(base) ? '\\' : '/';
  const trimmed = base.endsWith('/') || base.endsWith('\\') ? base.slice(0, -1) : base;
  return `${trimmed}${sep}${name}`;
}

function parentRemotePath(cur: string): string {
  // In RustDesk fs::read_dir: "" means Home directory, "/" means root / Windows drives list!
  if (!cur || cur === '/') return '/';
  if (/^[A-Za-z]:\\?$/.test(cur)) return '/';
  const sep = cur.includes('\\') ? '\\' : '/';
  const trimmed = cur.endsWith(sep) ? cur.slice(0, -1) : cur;
  const idx = trimmed.lastIndexOf(sep);
  if (idx <= 0) return '/';
  const parent = trimmed.slice(0, idx);
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
}

function buildBreadcrumbs(
  cur: string,
  thisPcLabel: string,
  rootTitle: string,
): Array<{ label: string; path: string }> {
  if (!cur || cur === '/') {
    return [{ label: rootTitle, path: '/' }];
  }
  const isWin = cur.includes('\\') || /^[A-Za-z]:/.test(cur);
  if (isWin) {
    const parts = cur.split('\\').filter(Boolean);
    const crumbs: Array<{ label: string; path: string }> = [{ label: thisPcLabel, path: '/' }];
    let acc = '';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (i === 0 && /^[A-Za-z]:$/.test(part)) {
        acc = `${part}\\`;
      } else {
        acc = acc.endsWith('\\') ? `${acc}${part}` : `${acc}\\${part}`;
      }
      crumbs.push({ label: part, path: acc });
    }
    return crumbs;
  }
  const parts = cur.split('/').filter(Boolean);
  const crumbs: Array<{ label: string; path: string }> = [{ label: '/', path: '/' }];
  let acc = '';
  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

export const FileTransferPanel: React.FC<FileTransferPanelProps> = ({
  t,
  open,
  target,
  serverConfig,
  authToken,
  clientDisplayName,
  password,
  selectedWindowsSid,
  onClose,
}) => {
  const auxRef = useRef<RustDeskAuxSession | null>(null);
  const selectedSidRef = useRef<number | undefined>(selectedWindowsSid);
  const [auxAttempt, setAuxAttempt] = useState(0);
  const [windowsSessions, setWindowsSessions] = useState<WindowsSessionsInfo | null>(null);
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
  const currentPathRef = useRef('');
  const [pathInput, setPathInput] = useState('');
  const [editingPath, setEditingPath] = useState(false);
  const pathInputRef = useRef<HTMLInputElement | null>(null);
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
    setWindowsSessions(null);
    if (selectedWindowsSid !== undefined && selectedSidRef.current === undefined) {
      selectedSidRef.current = selectedWindowsSid;
    }
    const aux = new RustDeskAuxSession(
      'file',
      target,
      serverConfig,
      authToken,
      clientDisplayName,
      password,
      {
        onWindowsSessions: (info) => {
          setWindowsSessions(info);
        },
        onSessionSwitchReconnect: (sid) => {
          selectedSidRef.current = sid;
          setWindowsSessions(null);
          setStatus('connecting');
          window.setTimeout(() => setAuxAttempt((n) => n + 1), 450);
        },
        onAuthenticated: () => {
          setWindowsSessions(null);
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
          const resolvedPath = path || '/';
          currentPathRef.current = resolvedPath;
          setCurrentPath(resolvedPath);
          setPathInput(resolvedPath);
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
            aux.readDir(currentPathRef.current, true);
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
      undefined,
      selectedSidRef.current,
    );
    auxRef.current = aux;
    void aux.start();

    return () => {
      aux.close();
      auxRef.current = null;
    };
  }, [open, target, serverConfig, authToken, clientDisplayName, password, auxAttempt, selectedWindowsSid]);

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
      className="remote-panel-surface"
      style={{
        position: 'fixed',
        top: 66,
        right: 16,
        width: 'min(540px, calc(100vw - 32px))',
        height: 'min(580px, calc(100vh - 90px))',
        zIndex: 520,
        borderRadius: 16,
        background: 'var(--md-surface)',
        border: '1px solid var(--md-card-outline)',
        boxShadow: 'var(--md-elev-2)',
        backdropFilter: 'blur(16px)',
        display: 'flex',
        flexDirection: 'column',
        color: 'var(--md-text)',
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
          background: 'var(--md-surface-container)',
          borderBottom: '1px solid var(--md-line)',
        }}
      >
        <HardDrive size={15} color="var(--md-primary)" />
        <span style={{ fontWeight: 600, fontSize: 13.5 }}>{t.auxFileTitle}</span>
        <span style={{ fontSize: 11.5, color: 'var(--md-text-3)' }}>
          {status === 'connecting' ? `${t.connecting}...` : status === 'ready' ? t.fileReady : t.fileError}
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
          <span>{t.fileUpload}</span>
        </button>
        <button
          type="button"
          className="gem-chip"
          style={{ height: 26, padding: '0 8px', fontSize: 11.5 }}
          disabled={status !== 'ready'}
          onClick={() => setCreatingDir((v) => !v)}
        >
          <FolderPlus size={12} />
          <span>{t.fileNewDir}</span>
        </button>
        <button
          type="button"
          onClick={onClose}
          style={{
            border: 'none',
            background: 'transparent',
            color: 'var(--md-text-2)',
            cursor: 'pointer',
            display: 'inline-flex',
          }}
        >
          <X size={16} />
        </button>
      </div>

      {/* Path bar: breadcrumb by default; click empty space or edit icon to type path */}
      <div
        style={{
          padding: '8px 12px',
          display: 'flex',
          gap: 6,
          alignItems: 'center',
          borderBottom: '1px solid var(--md-line)',
        }}
      >
        <button
          type="button"
          className="gem-chip"
          style={{ height: 28, padding: '0 8px' }}
          disabled={status !== 'ready' || currentPath === '/'}
          onClick={() => loadDir(parentRemotePath(currentPath))}
          title={t.fileParentDir}
        >
          <ArrowUp size={13} />
        </button>
        <button
          type="button"
          className="gem-chip"
          style={{ height: 28, padding: '0 8px' }}
          disabled={status !== 'ready'}
          onClick={() => loadDir('')}
          title={t.fileHomeDir}
        >
          <Home size={13} />
        </button>
        {editingPath ? (
          <input
            ref={pathInputRef}
            type="text"
            autoFocus
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            onBlur={() => setEditingPath(false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setEditingPath(false);
                loadDir(pathInput.trim());
              } else if (e.key === 'Escape') {
                setPathInput(currentPath);
                setEditingPath(false);
              }
            }}
            placeholder={t.filePathPlaceholder}
            style={{
              flex: 1,
              height: 28,
              padding: '0 10px',
              borderRadius: 8,
              border: '1px solid var(--md-primary)',
              background: 'var(--md-field)',
              color: 'var(--md-text)',
              fontSize: 12,
              outline: 'none',
            }}
          />
        ) : (
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setPathInput(currentPath);
                setEditingPath(true);
              }
            }}
            title={t.fileEditPath}
            style={{
              flex: 1,
              minWidth: 0,
              height: 28,
              padding: '0 6px',
              borderRadius: 8,
              border: '1px solid var(--md-card-outline)',
              background: 'var(--md-surface-container)',
              display: 'flex',
              alignItems: 'center',
              gap: 2,
              overflowX: 'auto',
              cursor: 'text',
              whiteSpace: 'nowrap',
            }}
          >
            {buildBreadcrumbs(currentPath, t.fileThisPc, t.fileRootTitle).map((crumb, idx, arr) => (
              <React.Fragment key={`${crumb.path}-${idx}`}>
                <button
                  type="button"
                  disabled={status !== 'ready'}
                  onClick={(e) => {
                    e.stopPropagation();
                    loadDir(crumb.path);
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: idx === arr.length - 1 ? 'var(--md-text)' : 'var(--md-text-2)',
                    fontWeight: idx === arr.length - 1 ? 600 : 400,
                    fontSize: 12,
                    padding: '2px 5px',
                    borderRadius: 5,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  {crumb.label}
                </button>
                {idx < arr.length - 1 && (
                  <ChevronRight size={12} color="var(--md-text-3)" style={{ flexShrink: 0 }} />
                )}
              </React.Fragment>
            ))}
            <div
              style={{ flex: 1, minWidth: 16, height: '100%' }}
              onClick={() => {
                setPathInput(currentPath);
                setEditingPath(true);
              }}
            />
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setPathInput(currentPath);
                setEditingPath(true);
              }}
              title={t.fileEditPath}
              style={{
                border: 'none',
                background: 'transparent',
                color: 'var(--md-text-3)',
                cursor: 'pointer',
                display: 'inline-flex',
                padding: 3,
                flexShrink: 0,
              }}
            >
              <Pencil size={11} />
            </button>
          </div>
        )}
        <button
          type="button"
          className="gem-chip"
          style={{ height: 28, padding: '0 8px' }}
          disabled={status !== 'ready'}
          onClick={() => loadDir(currentPath)}
          title={t.refresh}
        >
          <RefreshCw size={13} />
        </button>
      </div>

      {creatingDir && (
        <div
          style={{
            padding: '6px 12px',
            display: 'flex',
            gap: 6,
            background: 'var(--md-surface-container)',
            borderBottom: '1px solid var(--md-line)',
          }}
        >
          <input
            type="text"
            placeholder={t.fileNewDirPlaceholder}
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
              border: '1px solid var(--md-card-outline)',
              background: 'var(--md-field)',
              color: 'var(--md-text)',
              fontSize: 12,
            }}
          />
          <button
            type="button"
            className="btn-primary"
            style={{ height: 26, padding: '0 10px', fontSize: 11.5 }}
            onClick={handleCreateDir}
          >
            {t.fileCreate}
          </button>
        </div>
      )}

      {(errorMsg || transferMsg) && (
        <div
          style={{
            padding: '6px 12px',
            fontSize: 11.5,
            color: errorMsg ? 'var(--md-red)' : 'var(--md-primary)',
            background: 'var(--md-surface-container)',
            borderBottom: '1px solid var(--md-line)',
          }}
        >
          {errorMsg || transferMsg}
        </div>
      )}

      {windowsSessions && (
        <div
          style={{
            padding: '12px 14px',
            background: 'var(--md-surface-container)',
            borderBottom: '1px solid var(--md-line)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 12.5, fontWeight: 600 }}>
            {t.winSessionDesc}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {windowsSessions.sessions.map((s) => (
              <button
                key={s.sid}
                type="button"
                className="gem-chip"
                style={{ height: 30, padding: '0 10px', fontSize: 12 }}
                onClick={() => {
                  selectedSidRef.current = s.sid;
                  setWindowsSessions(null);
                  auxRef.current?.selectWindowsSession(s.sid);
                }}
              >
                <span>{s.name || `Session ${s.sid}`}</span>
                <span style={{ opacity: 0.65 }}>
                  (SID {s.sid}{s.sid === windowsSessions.currentSid ? ` · ${t.winSessionCurrent}` : ''})
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* File list */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '4px 6px' }}>
        {loading ? (
          <div style={{ padding: 20, textAlign: 'center', fontSize: 12.5, color: 'var(--md-text-3)' }}>
            {t.fileReading}
          </div>
        ) : entries.length === 0 ? (
          <div style={{ padding: 20, textAlign: 'center', fontSize: 12.5, color: 'var(--md-text-3)' }}>
            {t.fileEmpty}
          </div>
        ) : (
          entries.map((entry) => {
            const isDir = entry.entryType <= 3;
            return (
              <div
                key={`${entry.entryType}-${entry.name}`}
                onDoubleClick={() => {
                  if (isDir) loadDir(joinRemotePath(currentPath, entry.name, entry.entryType === 3));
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
                  <HardDrive size={15} color="var(--md-primary)" />
                ) : isDir ? (
                  <Folder size={15} color="#d97706" />
                ) : (
                  <File size={15} color="var(--md-text-3)" />
                )}
                <span
                  style={{
                    flex: 1,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  onClick={() => {
                    if (isDir) loadDir(joinRemotePath(currentPath, entry.name, entry.entryType === 3));
                  }}
                >
                  {entry.name}
                </span>
                {!isDir && (
                  <span style={{ fontSize: 11, color: 'var(--md-text-3)', flexShrink: 0 }}>
                    {formatBytes(entry.size)}
                  </span>
                )}
                {!isDir && (
                  <button
                    type="button"
                    title={t.fileDownload}
                    onClick={() => handleDownload(entry)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--md-primary)',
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
                    title={t.fileDelete}
                    onClick={() => handleDelete(entry)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--md-red)',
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
