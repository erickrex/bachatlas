import { render } from 'preact';
import { App } from './ui/App';
import './ui/app.css';

const root = document.getElementById('app');
if (!root) {
  throw new Error('BachAtlas: #app root element is missing from index.html');
}
render(<App />, root);
