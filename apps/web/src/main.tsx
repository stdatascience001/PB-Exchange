import React from 'react';
import ReactDOM from 'react-dom/client';
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import { App } from './App.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import './index.css';

// iPhone / iPad: Safari zooms the page in when a box with small text (under 16px) is tapped, and
// the app stays zoomed. maximum-scale=1 stops only that auto-zoom there — iOS still allows pinch
// zoom. Set on iOS only, because on Android it would also block pinch zoom.
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (isIOS) {
  const vp = document.querySelector('meta[name="viewport"]');
  if (vp && !/maximum-scale/.test(vp.getAttribute('content') || '')) {
    vp.setAttribute('content', `${vp.getAttribute('content')}, maximum-scale=1`);
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
      <ToastContainer position="top-right" theme="colored" autoClose={4000} newestOnTop />
    </ErrorBoundary>
  </React.StrictMode>
);

// Installable desktop / phone app (PWA): the service worker only shows offline.html when there is
// no internet — pages and the API always come from the server. Not in dev (Vite's own reload).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}
