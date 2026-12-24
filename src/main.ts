import { mount } from 'svelte';
import App from './App.svelte';
import { isAndroidWebview, startSystemChromeSync } from './lib/android-chrome';
import { layout } from './lib/layout-policy.svelte';
import './styles.css';

// Publish <html data-layout> before the first paint so the shell never flashes
// its desktop form on a phone.
layout.start();

const app = mount(App, { target: document.getElementById('app')! });

// Android: the status/navigation bar icons, window background and native splash follow the
// painted theme (and the first report releases the splash).
if (isAndroidWebview()) startSystemChromeSync();

export default app;
