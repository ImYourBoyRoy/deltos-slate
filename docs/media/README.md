# Pictures for the README and the guide

Taken from the real app with made-up documents. They are not runtime assets.

- `writing-dark.webp`: the writing page.
- `split-light.webp`: Split view.
- `library-dark.webp`: the library.
- `backup-light.webp`: Backup and sync in Settings.
- `light-theme.webp`, `dark-theme.webp`: the home screen.
- `phone.webp`: home, a document and the library on a phone, put side by side.

`pnpm docs:media` takes them again as PNG files in `src-tauri/target/readme-media`.
Convert them to WebP, and update the alt text in `README.md` and `DOCS.md` when the
design changed. Keep them free of private documents and user paths.
