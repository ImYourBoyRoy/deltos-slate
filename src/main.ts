import { mount } from 'svelte';
import App from './App.svelte';
import { layout } from './lib/layout-policy.svelte';
import './styles.css';

// Publish <html data-layout> before the first paint so the shell never flashes
// its desktop form on a phone.
layout.start();

const app = mount(App, { target: document.getElementById('app')! });

export default app;
