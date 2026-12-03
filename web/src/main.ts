import { mount } from 'svelte';
import App from './App.svelte';
// JetBrains Mono (OFL), bundled: the CSP only allows fonts from this origin.
import '@fontsource-variable/jetbrains-mono';
import './app.css';

const app = mount(App, { target: document.getElementById('app')! });

export default app;
