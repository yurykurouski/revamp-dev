import React from 'react';
import ReactDOM from 'react-dom/client';
import { prepareInitialLanguage } from './i18n/index.js';
import App from './App.js';
import { installGlobalErrorLogging } from './utils/globalErrorLogging.js';

installGlobalErrorLogging();

const rootElement = document.getElementById('root');

function render() {
  if (!rootElement) return;
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

// The saved language's bundle is loaded before the first render, so there is no English flash (REV-253)
void prepareInitialLanguage().finally(render);
