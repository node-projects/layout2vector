# CAD text encoding

Save DXFWriter strings as UTF-8. AcadDXFWriter uses UTF-8 from AC1021 onward and ASCII Unicode escapes for earlier versions. AcadDXFWriter returns bytes; do not convert those bytes through UTF-8 text serialization. DWG defaults to AC1021 for native Unicode text. Explicit legacy versions retain their own encoding limits.

Create and assign font-specific CAD text styles, using actual font filenames for Wingdings and Segoe UI. CAD previews map those filenames back to browser font-family names. Preserve the font requirement when moving drawings to another computer. Keep upstream text/font round-trip checks alongside the editor integration coverage.
