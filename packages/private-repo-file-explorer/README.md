# private-repo-file-explorer

> Share a private repo as if it were a public repo.

It's one page, `index.html`, that looks like GitHub's and browses a repo's files.

## On GitHub Pages

1. Copy [index.html](index.html) to the folder Pages serves.
2. List the files to show in a `tree.txt` beside it:

   ```sh
   find . -type f -not -path "*/.*" -not -path "*/node_modules/**" > tree.txt
   ```

Pages serves every file in its folder, listed or not.

lib's own files are at https://brianjenkins94.github.io/lib/private-repo-file-explorer/, where [build.ts](build.ts) puts
them: what git tracks, less dotfiles.

## On your machine

From lib's root, with the folder to browse:

```sh
npx tsx packages/private-repo-file-explorer ~/Documents/GitHub/editor
```

It listens on localhost only, and leaves out dotfiles and `node_modules`, as `tree.txt` does. `--port` picks the port.
