# Supported save versions

**Satisfactory 1.0 and later**: save version ≥ 46, header type 13 or 14. Earlier saves are rejected
with `unsupported_version` (Rob, 2026-11-29: "anything before 1.0 can be cut").

Library: `@etothepii/satisfactory-file-parser` **4.1.2**, `throwErrors: false`. "Header ✓" means every
`readHeader` field matched the library's own header parse. Counts are objects / objects with trailing
data / objects with raw-bytes properties.

## Tested in this package (Node, `parse.fixtures.test.ts`, 2026-11-29)

Public MIT saves from etothepii4/satisfactory-file-parser `src/test/` at commit
`9574911981d0cda60a554900d487738c38c9cf11`.

| File | Game | Header / Save / Build | Mods | Header | Objects / trailing / raw | Parse (Node) |
|---|---|---|---|---|---|---|
| Another-1-2.sav | 1.2 | 14 / 58 / 481836 | no | ✓ | 1066 / 115 / 0 | ~120 ms |
| Ported-11-to-12-Exp.sav | 1.1 → 1.2 | 14 / 58 / 481836 | yes | ✓ | 2784 / 384 / 0 | ~140 ms |
| Empty-Save-Before-1.2.sav | 1.1 | 14 / 53 / 474567 | no | ✓ | 983 / 98 / 0 | ~60 ms |
| Fresh-1.1-Dismantled.sav | 1.1 | 14 / 52 / 418783 | no | ✓ | 1465 / 123 / 0 | ~60 ms |
| Dunarr-019.sav | 1.1 + FicsIt-Networks | 14 / 52 / 460533 | yes | ✓ | 31388 / 15079 / 1 | ~1.4 s |
| pep-modtest-1.sav | 1.1, modded map | 14 / 52 / 433351 | yes | ✓ | 135 / 54 / 0 | ~45 ms |
| Release-032.sav | 1.0 | 13 / 46 / 368883 | no | ✓ | 6853 / 2172 / 0 | ~235 ms |
| FreshStartU8001-vehicles-2.sav | U8 | 13 / 42 / 273254 | yes | — | rejected: `unsupported_version` (pre-1.0) | — |

Every count that the spike's round 1 table also lists (Another-1-2, Ported-11-to-12-Exp,
Fresh-1.1-Dismantled, Release-032, pep-modtest-1, Dunarr-019) matches it exactly.

## From the spike only (same library and options, not re-run here)

| File | Game | Header / Save / Build | Source |
|---|---|---|---|
| rob-L33 Andarr_Small.sav | **1.2** | 14 / **60** / 520140 | spike round 2 (Rob's save) |
| rob-Ceeda-Pak_Large.sav | pre-1.2, modded | 14 / 52 / 445319 | spike round 2 (Rob's save) |
| 269.sav, 265.sav, 264_ohne_Mods.sav | U8 → 1.0 | 13 / 46 / 385279 | spike round 1 |

**SV 60 (1.2 at build 520140) has not been parsed by this package yet**: no public SV 60 save exists in
the corpus. Rob's `L33 Andarr` in `fixtures/local/` covers it once Track 2 runs.

## Rules in the reader

| Case | Result |
|---|---|
| Header type 13 (1.0) or 14 (1.1, 1.2), save version ≥ 46 | read, tested |
| Save version < 46 (U8 and older, even with header type 13) | `unsupported_version` |
| Header type < 13 | `unsupported_version` |
| Header type > 14 | `unsupported_version` |
| Save version > 60 | read; the parse decides |
| Body MD5 valid flag 0 | read, with a 16-hex fallback hash (not seen in any tested save) |
