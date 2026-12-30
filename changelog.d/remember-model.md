### Breaking

- The model you choose with Enter is remembered in every folder and after every restart. Questions in any folder, including `ata -p`, `ask`, `compose`, `verify` and `research`, now send relevant excerpts to that model's provider instead of answering with local excerpts outside the default folder. Use `--local` to keep a folder local. `ata model off` clears the remembered model everywhere.
