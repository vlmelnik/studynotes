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
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * Native file primitives for StudyNotes on Android:
 *  - atomicWrite: write sibling temp file + FileDescriptor.sync() + POSIX Os.rename()
 *  - atomicRename: optional FileDescriptor.sync() + POSIX Os.rename() (never deletes target first)
 *  - md5File: streaming 64 KiB MD5 without crossing the JS bridge with file bytes
 *  - cleanupTempFiles: remove leftover .sn-<hex>.tmp files from interrupted writes
 */
@CapacitorPlugin(name = "SnFiles")
public class SnFilesPlugin extends Plugin {

    private static final int HASH_BUFFER_BYTES = 64 * 1024;
    private static final Pattern TEMP_FILE_PATTERN = Pattern.compile("^\\.sn-[0-9a-f]+\\.tmp$");
    private static final char[] HEX = "0123456789abcdef".toCharArray();

    private final ExecutorService executor = Executors.newFixedThreadPool(2);
    private final SecureRandom random = new SecureRandom();

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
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

        executor.execute(() -> {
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
                call.resolve();
            } catch (Throwable err) {
                if (tmp != null) {
                    // Best-effort cleanup of temp file on failure.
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

        executor.execute(() -> {
            try {
                File src = resolveFile(directory, fromPath, false);
                File dst = resolveFile(directory, toPath, false);
                if (!src.exists()) {
                    call.reject("ENOENT: no such file or directory: " + fromPath, "ENOENT");
                    return;
                }
                File parent = dst.getParentFile();
                if (parent != null) {
                    ensureDir(parent);
                }
                if (sync && src.isFile()) {
                    fsyncFile(src);
                }
                Os.rename(src.getAbsolutePath(), dst.getAbsolutePath());
                call.resolve();
            } catch (Throwable err) {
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

        executor.execute(() -> {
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

        executor.execute(() -> {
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
            case "LIBRARY":
            case "LIBRARY_NO_CLOUD":
                return getContext().getFilesDir();
            case "CACHE":
            case "TEMPORARY":
                return getContext().getCacheDir();
            case "EXTERNAL":
                return getContext().getExternalFilesDir(null);
            case "EXTERNAL_CACHE":
                return getContext().getExternalCacheDir();
            default:
                throw new IllegalArgumentException("Unsupported directory: " + dir);
        }
    }

    private File resolveFile(String directory, String relPath, boolean allowRoot) throws IOException {
        File base = baseDirFor(directory);
        if (base == null) {
            throw new IOException("Storage directory unavailable: " + directory);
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
            if (allowRoot) {
                return base.getCanonicalFile();
            }
            throw new IllegalArgumentException("Path must not be empty");
        }
        String[] segments = clean.split("/");
        for (String seg : segments) {
            if (seg.isEmpty() || ".".equals(seg) || "..".equals(seg)) {
                throw new IllegalArgumentException("Invalid path segment in: " + relPath);
            }
        }
        File baseCanonical = base.getCanonicalFile();
        File target = new File(baseCanonical, clean).getCanonicalFile();
        String basePath = baseCanonical.getPath();
        String prefix = basePath.endsWith(File.separator) ? basePath : basePath + File.separator;
        if (!target.getPath().startsWith(prefix)) {
            throw new IllegalArgumentException("Path escapes storage root: " + relPath);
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
        try (RandomAccessFile raf = new RandomAccessFile(file, "rw")) {
            raf.getFD().sync();
        } catch (IOException rwErr) {
            // Fall back to read-only descriptor sync if file is read-only.
            try (FileInputStream fis = new FileInputStream(file)) {
                fis.getFD().sync();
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

    private static void rejectErrno(PluginCall call, String op, Throwable err) {
        String code = "EIO";
        if (err instanceof ErrnoException) {
            int e = ((ErrnoException) err).errno;
            if (e == OsConstants.ENOENT) code = "ENOENT";
            else if (e == OsConstants.EISDIR) code = "EISDIR";
            else if (e == OsConstants.ENOTDIR) code = "ENOTDIR";
            else if (e == OsConstants.EEXIST) code = "EEXIST";
            else if (e == OsConstants.ENOTEMPTY) code = "ENOTEMPTY";
            else if (e == OsConstants.EACCES || e == OsConstants.EPERM) code = "EACCES";
            else if (e == OsConstants.EINVAL) code = "EINVAL";
            else if (e == OsConstants.ENOSPC) code = "ENOSPC";
            else if (e == OsConstants.EXDEV) code = "EXDEV";
        } else if (err instanceof IllegalArgumentException) {
            code = "EINVAL";
        } else if (err instanceof NoSuchAlgorithmException) {
            code = "EIO";
        } else if (err.getMessage() != null && err.getMessage().startsWith("ENOTDIR:")) {
            code = "ENOTDIR";
        }
        String msg = err.getMessage() != null ? err.getMessage() : err.toString();
        call.reject(op + ": " + msg, code);
    }
}
