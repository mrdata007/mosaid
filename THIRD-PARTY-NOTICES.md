# Third-party notices

## Steel_Section_Database (dimensions of hot-rolled steel sections)

Used in `db/seed/calc-libraries/steel_profiles.json` (Calculateur de devis, migration 1405): the nominal dimensions
(h, b, tw, tf, r; UPN r1, r2, slope, x_tf; angles b, t, r1, r2) of the IPE, HEA, HEB, UPN and equal-leg angle series,
taken from https://github.com/ulmewix/Steel_Section_Database at commit 524172a3fff6a2c4da03f56a577402aa3a88876a
(files data/ipe/IPE.csv, data/hea/HEA.csv, data/heb/HEB.csv, data/upn/UPN.csv, data/l/L-EQ.csv). Data only: no code
was copied. The masses (kg/m) and paint surfaces (m²/m) in the seed file are computed by Mosaid from these dimensions.

```
MIT License

Copyright (c) 2026 Adam Koudelka

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
