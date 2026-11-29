import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppShell } from './app/AppShell';
import { startStream } from './net/stream';
import './styles/tokens.css';
import './styles/base.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing dashboard mount point');
createRoot(root).render(<StrictMode><AppShell /></StrictMode>);

const stopStream = startStream();
if (import.meta.hot) import.meta.hot.dispose(stopStream);
