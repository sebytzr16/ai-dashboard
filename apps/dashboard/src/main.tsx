import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppShell } from './app/AppShell';
import { startStream } from './net/stream';
import { readPath, shouldStartStream } from './app/router';
import 'uplot/dist/uPlot.min.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/charts.css';
import './styles/overview.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing dashboard mount point');
createRoot(root).render(<StrictMode><AppShell /></StrictMode>);

const stopStream = shouldStartStream(readPath()) ? startStream() : () => {};
if (import.meta.hot) import.meta.hot.dispose(stopStream);
