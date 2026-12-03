import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import '@ui-sdk/core/web.css';
import './styles.css';
import './theme.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('BiReel: index.html is missing the #root element');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
