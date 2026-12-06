'use strict';
// The platform adapter: the only things the library, sync, backup and export
// logic may need from the device. Desktop uses Node fs (./node.js), tests and
// the browser use memory (./memory.js), Android will use Capacitor. The
// behaviour every implementation must show is pinned down by
// test/unit/platform/contract.js; these typedefs only describe the shape.
//
// Paths: every `p` below is a library-relative POSIX path ('' = the library
// root) and goes through src/shared/paths.js `normalize`. A path that escapes
// the root ('../x', '/abs', 'a/../../x', 'a\\b', NUL) makes the call reject;
// nothing is touched on disk. Methods that change something (writeAtomic,
// mkdir, rename, remove, removeFile, removeEmptyDir, copy target) also refuse the root itself.
//
// Errors: a missing file rejects with an Error whose `code` is 'ENOENT'
// (readFile, readText, rename and copy sources). Other failures carry the
// usual Node-style codes where the platform provides them.

/**
 * @typedef {Object} PlatformEntry  one item of a folder listing
 * @property {string} name     file or folder name (no slashes)
 * @property {boolean} dir     true for a folder
 * @property {number} size     bytes; 0 for folders
 * @property {number} mtimeMs  last change, ms since 1970 (may have a fraction)
 */

/**
 * @typedef {Object} PlatformStat
 * @property {boolean} dir
 * @property {number} size     bytes; 0 for folders
 * @property {number} mtimeMs
 */

/**
 * @typedef {Object} PlatformFs
 * @property {(p: string) => Promise<Uint8Array>} readFile
 *   Whole file as a plain Uint8Array (not a Node Buffer).
 * @property {(p: string) => Promise<string>} readText
 *   Whole file decoded as UTF-8; a leading byte-order mark is dropped.
 * @property {(p: string, data: Uint8Array|string) => Promise<void>} writeAtomic
 *   Replaces the file in one step: a reader sees the old or the new content,
 *   never a half-written file, also after a crash. Strings are written as
 *   UTF-8. Creates missing parent folders. Concurrent writes to one path:
 *   one complete content wins. While a write runs, a `<name>.<…>.tmp` file
 *   may be visible next to the target (the sync code already ignores *.tmp).
 * @property {(dir: string, opts?: {directoryStats?: boolean, stats?: boolean, strict?: boolean, filter?: (name: string, dir: boolean) => boolean}) => Promise<PlatformEntry[]>} list
 *   Direct children sorted by name (plain code-unit order). A missing folder
 *   gives []. Only files and folders are listed (desktop: symlinks and other
 *   special entries are skipped). The optional filter runs before stat.
 *   With directoryStats: false folders have mtimeMs: 0. With stats: false
 *   all entries have size and mtimeMs of 0, without a separate stat.
 *   Entries that disappear or cannot be read are left out. Strict listings
 *   reject instead, including when the listed directory is missing.
 * @property {(p: string) => Promise<PlatformStat|null>} stat
 *   null when nothing exists at p.
 * @property {(p: string) => Promise<void>} mkdirp
 *   Creates the folder and its parents; an existing folder is fine.
 * @property {(p: string) => Promise<void>} mkdir
 *   Creates one folder under an existing parent. An existing entry gives EEXIST.
 * @property {(from: string, to: string, opts?: {directory?: boolean}) => Promise<void>} rename
 *   Moves a file or folder. A file replaces an existing file at `to`; a
 *   folder may only move to a path that does not exist yet. Creates the
 *   parent folders of `to`. Callers may set directory when the source is
 *   known to be a directory.
 * @property {(p: string, opts?: {retry?: boolean}) => Promise<void>} remove
 *   Deletes a file or folder tree. Missing: no error. With retry enabled,
 *   desktop retries transient filesystem locks.
 * @property {(p: string) => Promise<void>} removeFile
 *   Deletes a file. Missing: no error. Rejects directories.
 * @property {(p: string) => Promise<void>} removeEmptyDir
 *   Deletes only an empty directory. Rejects files, missing and non-empty directories.
 * @property {(p: string) => Promise<string>} md5File
 *   Lowercase hex MD5 of file contents. Disk adapters hash in bounded chunks.
 * @property {(from: string, to: string) => Promise<void>} copy
 *   Copies a file (replacing an existing file at `to`, never leaving a
 *   half-written copy) or a folder with its contents (merged into `to`).
 *   Creates parent folders. The copy's mtime is not specified.
 * @property {(<T>(fn: (fs: PlatformFs) => Promise<T>) => Promise<T>)} [batch]
 *   Optional (implemented by transactional adapters such as IndexedDB).
 *   Runs a multi-step sequence of reads/writes against a staged fs and commits
 *   the net diff in a single atomic transaction; if `fn` throws or the commit
 *   fails, nothing is published.
 * @property {(source: PlatformFs, from: string, to: string, opts?: {link?: boolean}) => Promise<void>} [importFrom]
 *   Optional. Copies the file `from` of another PlatformFs (e.g. the library)
 *   to `to` here (e.g. the backup folder) without loading it into memory;
 *   creates parent folders; a missing source rejects with ENOENT. With
 *   link: true a hard link is tried first (see features.hardLinks). Without
 *   this method callers read the file and writeAtomic it.
 */

/**
 * @typedef {Object} PlatformHash
 * @property {(bytes: Uint8Array|string) => Promise<string>} md5     lowercase hex; strings as UTF-8
 * @property {(bytes: Uint8Array|string) => Promise<string>} sha1    lowercase hex; strings as UTF-8
 * @property {(bytes: Uint8Array|string) => Promise<string>} sha256  lowercase hex; strings as UTF-8
 */

/**
 * @typedef {Object} Platform
 * @property {PlatformFs} fs
 * @property {PlatformHash} hash
 * @property {() => string} uuid  random RFC 4122 version 4 id, lowercase
 * @property {(n: number) => string} randomHex  n random bytes as lowercase hex
 * @property {() => number} now   current time in ms since 1970
 * @property {PlatformFeatures} [features]  missing: all false
 * @property {PlatformZip} [zip]  .studynotes archives; missing: no backup
 *   export / import (the host reports the `backups` capability as off)
 */

/**
 * @typedef {Object} PlatformFeatures
 * @property {boolean} hardLinks  importFrom(…, { link: true }) can hard-link
 *   (desktop: yes, falling back to a copy across drives; memory: no)
 * @property {boolean} [caseInsensitive]  paths match case-insensitively
 */

/**
 * @typedef {Object} PlatformZip
 * @property {(target: string) => PlatformZipWriter} create
 *   New archive at `target`, a location outside the library (desktop: an
 *   absolute file path). Written to `<target>.part` and moved in place by finish().
 * @property {(source: string) => Promise<PlatformZipReader>} open
 *   Reads the archive at `source` (desktop: an absolute file path).
 */

/**
 * @typedef {Object} PlatformZipWriter
 * @property {(p: string, name: string, opts?: {compress?: boolean}) => Promise<void>|void} addFile
 *   Adds the platform file `p` as entry `name` (read when the archive is written).
 * @property {(bytes: Uint8Array, name: string) => void} addBytes
 * @property {() => Promise<{bytes: number}>} finish  writes the archive; its size
 * @property {() => Promise<void>} abort  closes streams and removes the temporary archive
 */

/**
 * @typedef {Object} PlatformZipReader
 * @property {{name: string}[]} entries  every entry in archive order
 * @property {(entry: {name: string}) => Promise<Uint8Array>} read
 * @property {(entry: {name: string}, p: string) => Promise<void>} extract
 *   Writes the entry to the platform file `p`, creating parent folders.
 * @property {() => void} close
 */

module.exports = {};
