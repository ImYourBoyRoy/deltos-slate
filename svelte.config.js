// Plain Svelte configuration for Vite. This project intentionally does not use SvelteKit.
// Every component is runes-only; enforce it so a legacy `export let` / `$:` cannot return.
export default {
  compilerOptions: {
    runes: true,
  },
};
