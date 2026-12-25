import React from 'react';
import ReactDOM from 'react-dom/client';
import '@/styles/global.scss';
import '@/styles/views.scss';
import App from './App';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

if (typeof window !== 'undefined' && 'serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/webclient2/sw.js', { scope: '/webclient2/' })
      .catch(() => {
        // Ignore registration failures on self-signed / non-SW contexts
      });
  });
}
