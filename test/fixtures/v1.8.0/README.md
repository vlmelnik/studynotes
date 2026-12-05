# 1.8.0 reading code (frozen)

Pure modules of the last public release, copied unchanged with
`git show v1.8.0:src/shared/<file>.js`. test/unit/shared/compat-1.8.test.js
reads notebooks written by the current version with them. Do not edit.
Its DOM sanitiser (renderer) is not here: in 1.8.0 an edited heading becomes
plain big bold text, an edited formula keeps its $…$ text.
