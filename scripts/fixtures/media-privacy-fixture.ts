// Mounts the production MarkdownView with remote-media loading toggled by the
// browser gate. Importing `svelte` here (instead of a Vite-internal
// /node_modules/.vite/deps path) lets Vite resolve the dependency normally.
import { mount, unmount } from 'svelte';
import MarkdownView from '../../src/components/MarkdownView.svelte';
import '../../src/styles/markdown-view.css';

let mounted: ReturnType<typeof mount> | undefined;

async function mountMediaFixture(allowed: boolean, belowViewport = false): Promise<void> {
  if (mounted) await unmount(mounted);
  document.body.replaceChildren();
  const target = document.createElement('main');
  document.body.append(target);
  const source = 'Embedded video';
  mounted = mount(MarkdownView, {
    target,
    props: {
      html: `${belowViewport ? '<div style="height:3000px">Spacer</div>' : ''}<iframe src="https://www.youtube-nocookie.com/embed/abcdefghi" title="Test video"></iframe>`,
      source,
      renderedSource: source,
      sourceMap: { version: 1, sourceHash: 'sha256:privacy-fixture', spans: [] },
      allowRemoteImages: allowed,
    },
  });
}

Object.assign(window, { mountMediaFixture });
