package io.github.vlmelnik.studynotes;

import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.regex.Pattern;

/**
 * Native file primitives for StudyNotes on Android:
 *  - atomicWrite: write sibling temp file + FileDescriptor.sync() + POSIX Os.rename() + parent dir fsync
 *  - atomicRename: optional FileDescriptor.sync() + POSIX Os.rename() + parent dir fsync (never deletes target first)
 *  - md5File: streaming 64 KiB MD5 without crossing the JS bridge with file bytes
 *  - cleanupTempFiles: remove leftover .sn-<hex>.tmp files from interrupted writes
 *
 * Restricted to app-private DATA/{library,state} and CACHE/export roots.
 */
@CapacitorPlugin(name = "SnFiles")
public class SnFilesPlugin extends Plugin {

    private static final int HASH_BUFFER_BYTES = 64 * 1024;
    private static final Pattern TEMP_FILE_PATTERN = Pattern.compile("^\\.sn-[0-9a-f]+\\.tmp$");
    private static final char[] HEX = "0123456789abcdef".toCharArray();

    // Single-threaded FIFO executor guarantees writes to the same path never
    // overtake each other, and shutdown() drains queued writes on destroy.
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final SecureRandom random = new SecureRandom();

    @Override
    protected void handleOnDestroy() {
        executor.shutdown();
        super.handleOnDestroy();
    }

    private void runAsync(PluginCall call, String op, Runnable task) {
        try {
            executor.execute(task);
        } catch (RejectedExecutionException err) {
            call.reject(op + ": plugin is shutting down", "EIO");
        }
    }

    @PluginMethod
    public void atomicWrite(PluginCall call) {
        String relPath = call.getString("path");
        String data = call.getString("data");
        String directory = call.getString("directory", "DATA");
        if (relPath == null || relPath.isEmpty()) {
            call.reject("atomicWrite: path is required", "EINVAL");
            return;
        }
        if (data == null) {
            call.reject("atomicWrite: data is required", "EINVAL");
            return;
        }

        runAsync(call, "atomicWrite", () -> {
            File tmp = null;
            try {
                File target = resolveFile(directory, relPath, false);
                if (target.exists() && target.isDirectory()) {
                    call.reject("EISDIR: is a directory: " + relPath, "EISDIR");
                    return;
                }
                File parent = target.getParentFile();
                if (parent == null) {
                    call.reject("EINVAL: missing parent directory", "EINVAL");
                    return;
                }
                ensureDir(parent);

                byte[] bytes = data.isEmpty() ? new byte[0] : Base64.decode(data, Base64.DEFAULT);
                tmp = new File(parent, ".sn-" + randomHex(8) + ".tmp");
                try (FileOutputStream fos = new FileOutputStream(tmp)) {
                    if (bytes.length > 0) {
                        fos.write(bytes);
                    }
                    fos.flush();
                    fos.getFD().sync();
                }
                Os.rename(tmp.getAbsolutePath(), target.getAbsolutePath());
                tmp = null;
                fsyncDir(parent);
                call.resolve();
            } catch (Throwable err) {
                if (tmp != null) {
                    // Best-effort cleanup of incomplete temp file on failure.
                    tmp.delete();
                }
                rejectErrno(call, "atomicWrite", err);
            }
        });
    }

    @PluginMethod
    public void atomicRename(PluginCall call) {
        String fromPath = call.getString("from");
        String toPath = call.getString("to");
        String directory = call.getString("directory", "DATA");
        boolean sync = Boolean.TRUE.equals(call.getBoolean("sync", true));
        if (fromPath == null || fromPath.isEmpty() || toPath == null || toPath.isEmpty()) {
            call.reject("atomicRename: from and to are required", "EINVAL");
            return;
        }

        runAsync(call, "atomicRename", () -> {
            File tempToClean = null;
            try {
                File src = resolveFile(directory, fromPath, false);
                File dst = resolveFile(directory, toPath, false);
                if (!src.exists()) {
                    call.reject("ENOENT: no such file or directory: " + fromPath, "ENOENT");
                    return;
                }
                File srcParent = src.getParentFile();
                File parent = dst.getParentFile();
                if (parent != null) {
                    ensureDir(parent);
                }
                if (sync && src.isFile()) {
                    if (TEMP_FILE_PATTERN.matcher(src.getName()).matches()) {
                        tempToClean = src;
                    }
                    fsyncFile(src);
                }
                Os.rename(src.getAbsolutePath(), dst.getAbsolutePath());
                tempToClean = null;
                if (parent != null) {
                    fsyncDir(parent);
                }
                if (srcParent != null && !srcParent.equals(parent)) {
                    fsyncDir(srcParent);
                }
                call.resolve();
            } catch (Throwable err) {
                if (tempToClean != null) {
                    // Abort rename and delete incomplete temp file on sync/rename failure.
                    tempToClean.delete();
                }
                rejectErrno(call, "atomicRename", err);
            }
        });
    }

    @PluginMethod
    public void md5File(PluginCall call) {
        String relPath = call.getString("path");
        String directory = call.getString("directory", "DATA");
        if (relPath == null || relPath.isEmpty()) {
            call.reject("md5File: path is required", "EINVAL");
            return;
        }

        runAsync(call, "md5File", () -> {
            try {
                File file = resolveFile(directory, relPath, false);
                if (!file.exists()) {
                    call.reject("ENOENT: no such file: " + relPath, "ENOENT");
                    return;
                }
                if (file.isDirectory()) {
                    call.reject("EISDIR: is a directory: " + relPath, "EISDIR");
                    return;
                }
                MessageDigest md = MessageDigest.getInstance("MD5");
                byte[] buf = new byte[HASH_BUFFER_BYTES];
                try (FileInputStream fis = new FileInputStream(file)) {
                    int n;
                    while ((n = fis.read(buf)) != -1) {
                        md.update(buf, 0, n);
                    }
                }
                JSObject ret = new JSObject();
                ret.put("md5", toHex(md.digest()));
                call.resolve(ret);
            } catch (Throwable err) {
                rejectErrno(call, "md5File", err);
            }
        });
    }

    @PluginMethod
    public void cleanupTempFiles(PluginCall call) {
        String rootDir = call.getString("rootDir", "");
        String directory = call.getString("directory", "DATA");

        runAsync(call, "cleanupTempFiles", () -> {
            try {
                File root = resolveFile(directory, rootDir == null ? "" : rootDir, true);
                int removed = root.isDirectory() ? sweepTempFiles(root, 0) : 0;
                JSObject ret = new JSObject();
                ret.put("removed", removed);
                call.resolve(ret);
            } catch (Throwable err) {
                rejectErrno(call, "cleanupTempFiles", err);
            }
        });
    }

    private int sweepTempFiles(File dir, int depth) {
        if (depth > 20 || Files.isSymbolicLink(dir.toPath())) {
            return 0;
        }
        File[] children = dir.listFiles();
        if (children == null) {
            return 0;
        }
        int removed = 0;
        for (File child : children) {
            if (Files.isSymbolicLink(child.toPath())) {
                continue;
            }
            if (child.isDirectory()) {
                removed += sweepTempFiles(child, depth + 1);
            } else if (child.isFile() && TEMP_FILE_PATTERN.matcher(child.getName()).matches()) {
                if (child.delete()) {
                    removed++;
                }
            }
        }
        return removed;
    }

    private File baseDirFor(String directory) {
        String dir = directory == null ? "DATA" : directory;
        switch (dir) {
            case "DATA":
                return getContext().getFilesDir();
            case "CACHE":
                return getContext().getCacheDir();
            default:
                throw new IllegalArgumentException("Unsupported directory: " + dir);
        }
    }

    private static boolean isAllowedRoot(String directory, String rootSegment) {
        String dir = directory == null ? "DATA" : directory;
        if ("DATA".equals(dir)) {
            return "library".equals(rootSegment) || "state".equals(rootSegment);
        }
        if ("CACHE".equals(dir)) {
            return "export".equals(rootSegment);
        }
        return false;
    }

    private File resolveFile(String directory, String relPath, boolean allowRoot) throws IOException {
        String dir = directory == null ? "DATA" : directory;
        File base = baseDirFor(dir);
        if (base == null) {
            throw new IOException("Storage directory unavailable: " + dir);
        }
        String clean = relPath == null ? "" : relPath.replace('\\', '/');
        while (clean.startsWith("/")) {
            clean = clean.substring(1);
        }
        while (clean.endsWith("/")) {
            clean = clean.substring(0, clean.length() - 1);
        }
        if (clean.indexOf('\0') >= 0) {
            throw new IllegalArgumentException("Path contains NUL byte");
        }
        if (clean.isEmpty()) {
            throw new IllegalArgumentException("Path must specify an allowed root");
        }
        String[] segments = clean.split("/");
        for (String seg : segments) {
            if (seg.isEmpty() || ".".equals(seg) || "..".equals(seg)) {
                throw new IllegalArgumentException("Invalid path segment in: " + relPath);
            }
        }
        String rootSeg = segments[0];
        if (!isAllowedRoot(dir, rootSeg)) {
            throw new IllegalArgumentException("Path outside allowed roots (" + dir + "): " + relPath);
        }
        if (!allowRoot && segments.length < 2) {
            throw new IllegalArgumentException("Refusing to target root directory: " + relPath);
        }
        File baseCanonical = base.getCanonicalFile();
        File allowedRoot = new File(baseCanonical, rootSeg).getCanonicalFile();
        File target = new File(baseCanonical, clean).getCanonicalFile();
        String rootPath = allowedRoot.getPath();
        String prefix = rootPath.endsWith(File.separator) ? rootPath : rootPath + File.separator;
        if (target.equals(allowedRoot)) {
            if (!allowRoot) {
                throw new IllegalArgumentException("Refusing to target root directory: " + relPath);
            }
            return target;
        }
        if (!target.getPath().startsWith(prefix)) {
            throw new IllegalArgumentException("Path escapes allowed root: " + relPath);
        }
        return target;
    }

    private void ensureDir(File dir) throws IOException {
        if (dir.isDirectory()) {
            return;
        }
        if (dir.exists()) {
            throw new IOException("ENOTDIR: parent is a file: " + dir.getName());
        }
        if (!dir.mkdirs() && !dir.isDirectory()) {
            for (File cur = dir.getParentFile(); cur != null; cur = cur.getParentFile()) {
                if (cur.exists()) {
                    if (!cur.isDirectory()) {
                        throw new IOException("ENOTDIR: ancestor is a file: " + cur.getName());
                    }
                    break;
                }
            }
            throw new IOException("Could not create directory: " + dir.getName());
        }
    }

    private void fsyncFile(File file) throws IOException {
        RandomAccessFile raf;
        try {
            raf = new RandomAccessFile(file, "rw");
        } catch (IOException openErr) {
            // Fall back to a read-only descriptor ONLY if opening read-write failed
            // (e.g. read-only file). Any sync failure must abort the write/rename.
            try (FileInputStream fis = new FileInputStream(file)) {
                fis.getFD().sync();
            }
            return;
        }
        try (RandomAccessFile opened = raf) {
            opened.getFD().sync();
        }
    }

    private void fsyncDir(File dir) throws IOException {
        if (dir == null) {
            return;
        }
        FileDescriptor fd = null;
        try {
            fd = Os.open(dir.getAbsolutePath(), OsConstants.O_RDONLY, 0);
            Os.fsync(fd);
        } catch (ErrnoException err) {
            if (err.errno != OsConstants.EINVAL
                && err.errno != OsConstants.EOPNOTSUPP
                && err.errno != OsConstants.EROFS) {
                throw new IOException("fsyncDir failed: " + err.getMessage(), err);
            }
        } finally {
            if (fd != null) {
                try {
                    Os.close(fd);
                } catch (ErrnoException ignored) {
                    // Best-effort close.
                }
            }
        }
    }

    private String randomHex(int numBytes) {
        byte[] b = new byte[numBytes];
        random.nextBytes(b);
        return toHex(b);
    }

    private static String toHex(byte[] bytes) {
        char[] out = new char[bytes.length * 2];
        for (int i = 0; i < bytes.length; i++) {
            int v = bytes[i] & 0xff;
            out[i * 2] = HEX[v >>> 4];
            out[i * 2 + 1] = HEX[v & 0x0f];
        }
        return new String(out);
    }

    private static String codeFromErrno(int e) {
        if (e == OsConstants.ENOENT) return "ENOENT";
        if (e == OsConstants.EISDIR) return "EISDIR";
        if (e == OsConstants.ENOTDIR) return "ENOTDIR";
        if (e == OsConstants.EEXIST) return "EEXIST";
        if (e == OsConstants.ENOTEMPTY) return "ENOTEMPTY";
        if (e == OsConstants.EACCES || e == OsConstants.EPERM || e == OsConstants.EROFS) return "EACCES";
        if (e == OsConstants.EINVAL) return "EINVAL";
        if (e == OsConstants.ENOSPC || e == OsConstants.EDQUOT) return "ENOSPC";
        if (e == OsConstants.EXDEV) return "EXDEV";
        return null;
    }

    private static String classifyThrowable(Throwable err) {
        // Walk the full cause chain first because Java I/O (FileOutputStream,
        // SyncFailedException, etc.) wraps Android ErrnoException inside IOException.
        int depth = 0;
        for (Throwable cur = err; cur != null && depth < 16; cur = cur.getCause(), depth++) {
            if (cur instanceof ErrnoException) {
                String mapped = codeFromErrno(((ErrnoException) cur).errno);
                if (mapped != null) {
                    return mapped;
                }
            }
        }
        depth = 0;
        for (Throwable cur = err; cur != null && depth < 16; cur = cur.getCause(), depth++) {
            if (cur instanceof IllegalArgumentException) {
                return "EINVAL";
            }
            if (cur instanceof NoSuchAlgorithmException) {
                return "EIO";
            }
            String m = cur.getMessage();
            if (m != null) {
                if (m.startsWith("ENOTDIR:")) {
                    return "ENOTDIR";
                }
                String lower = m.toLowerCase(Locale.ROOT);
                if (lower.contains("enospc") || lower.contains("no space left on device")) {
                    return "ENOSPC";
                }
            }
        }
        return "EIO";
    }

    private static void rejectErrno(PluginCall call, String op, Throwable err) {
        String code = classifyThrowable(err);
        String msg = err.getMessage() != null ? err.getMessage() : err.toString();
        call.reject(op + ": " + msg, code);
    }
}
