# lib

> An experiment using GitHub Pages as a personal code library.

## Contributors

### Windows

> [!NOTE]
> Windows users need to set their `npm` script shell to [Git Bash](https://git-scm.com/) for the package scripts to function correctly.

```
npm config set script-shell "C:\\Program Files\\Git\\bin\\bash.exe"
```

> [!NOTE]
> Windows users should to set their `git` config accordingly:

```
git config --global core.eol lf
git config --global core.autocrlf input
```

## Exceptions

Where lib departs from [CLAUDE.md](CLAUDE.md), and why.

- **The ESLint config is `eslint.config.ts`, with `jiti`.** lib lints itself with util's preset from source
  (`util/eslint.ts`), and Node can't import a `.ts` file by its extensionless name from a `.js` config. Consumers
  import the published preset, so theirs is `.js`.
