import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import './studio.css';
import './workbench.css';
import './insights.css';
import './conversation.css';
import './chart-search.css';
import './library.css';


createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
