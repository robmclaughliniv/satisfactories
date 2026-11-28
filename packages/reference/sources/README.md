# Vendored sources

| File | Source | Commit | License | Retrieved |
| --- | --- | --- | --- | --- |
| `greeny-1.0.json` | https://github.com/greeny/SatisfactoryTools, `data/data1.0.json` (master) | `fb43f813c03eb306b0e8d0047a8c53ae010044e0` (2026-10-16) | MIT, Copyright (c) 2019 greeny (see below) | 2026-11-28 |

SHA-256 of `greeny-1.0.json`: `4caf63ba1cfd495eb33534fd5d1ae92631e786e72ad833e39357cb5194faa35f` (unmodified copy).

## License

greeny/SatisfactoryTools is MIT licensed. Its LICENSE carves out one thing: the item images in
`www/assets/images/items` belong to Coffee Stain Studios and may not be reused by forks or
derivative works. We vendor only `data1.0.json` (no images), so the MIT terms apply. MIT notice:

> Copyright (c) 2019 greeny
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction,
> including without limitation the rights to use, copy, modify, merge, publish, distribute,
> sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
> NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
> OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Why 1.0 and not 1.2.4.1

The greeny repo is deprecated (its README points to https://github.com/SatisfactoryTools/SFTools)
and its `data/` stops at 1.0. SFTools (also MIT) serves 1.2.4.1 from its API, not from git, so there
is no commit to pin and no license file covering the served data. 1.0 is the same file today's app
data was generated from. Replace with 1.2 data (SFTools export or the game's Docs file) when available.

## Hand-maintained inputs

- `greeny-item-forms.json`: gases (greeny only has a `liquid` flag).
- `greeny-extra-extractors.json`: Water Extractor and Resource Well Pressurizer, which greeny keeps outside `miners`.
- `legacy-overrides.json`: app display names that don't match greeny's (`Oil`, `Screws`, …).
