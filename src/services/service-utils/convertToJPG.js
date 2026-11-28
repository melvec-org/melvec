const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { assertValidFilePath } = require('./fileUtils');

const SUPPORTED_SOURCE_EXTENSIONS = new Set(['.bmp', '.heic', '.gif', '.heics', '.jp2', '.pdf', '.pict']);
const JPG_EXTENSIONS = new Set(['.jpg', '.jpeg']);

/**
 * Executes a native command and resolves with its stdout/stderr output.
 *
 * @param {string} command Command or executable name to run.
 * @param {string[]} [args=[]] Arguments passed to the command.
 * @returns {Promise<{stdout: string, stderr: string}>} Process output when the command exits successfully.
 * @throws {Error} When the command exits with an error.
 */
const execFileAsync = (command, args = []) =>
    new Promise((resolve, reject) => {
        execFile(command, args, (error, stdout, stderr) => {
            if (error) {
                reject(new Error(stderr || error.message));
                return;
            }

            resolve({ stdout, stderr });
        });
    });

/**
 * Formats a JavaScript Date for macOS SetFile's creation-date argument.
 *
 * @param {Date} date File creation date to format.
 * @returns {string} Date formatted as MM/DD/YYYY HH:mm:ss.
 */
const getSetFileDateValue = (date) => {
    const pad = (value) => String(value).padStart(2, '0');

    return `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()} ${pad(date.getHours())}:${pad(
        date.getMinutes()
    )}:${pad(date.getSeconds())}`;
};

/**
 * Restores timestamps on the converted JPG from the original file.
 *
 * Access and modified times are restored through Node's fs.utimes. Creation time is best-effort
 * on macOS through /usr/bin/SetFile and is silently skipped when SetFile is unavailable.
 *
 * @param {string} outputFilePath Converted JPG path.
 * @param {fs.Stats} inputStats Stat object from the source file.
 * @returns {Promise<void>}
 * @throws {Error} When access or modified timestamp restoration fails.
 */
const restoreFileTimestamps = async (outputFilePath, inputStats) => {
    await fs.promises.utimes(outputFilePath, inputStats.atime, inputStats.mtime);

    if (inputStats.birthtime instanceof Date && Number.isFinite(inputStats.birthtime.getTime())) {
        try {
            await execFileAsync('/usr/bin/SetFile', ['-d', getSetFileDateValue(inputStats.birthtime), outputFilePath]);
        } catch (_) {
            // SetFile is only available when Apple developer tools are installed. fs.utimes above still
            // preserves the portable timestamps supported by Node.js.
        }
    }
};

/**
 * Converts a supported source image/document to a full-quality JPG using macOS sips.
 *
 * Supported source extensions are bmp, heic, gif, heics, jp2, pdf, and pict. The output path must
 * end in .jpg or .jpeg. The function creates the output directory when needed and restores the
 * source file timestamps on the converted JPG after conversion.
 *
 * @param {string} inputFilePath Source file path to convert.
 * @param {string} outputFilePath Destination .jpg/.jpeg file path.
 * @returns {Promise<string>} Resolved output file path.
 * @throws {Error} When not running on macOS, paths are invalid, input/output paths are the same,
 * input type is unsupported, output extension is not JPG/JPEG, input file is missing, sips fails,
 * or output file is not created.
 */
const convertToJPG = async (inputFilePath, outputFilePath) => {
    if (process.platform !== 'darwin') {
        throw new Error('convertToJPG: sips conversion is only supported on macOS');
    }

    assertValidFilePath(inputFilePath, 'inputFilePath');
    assertValidFilePath(outputFilePath, 'outputFilePath');

    const resolvedInputFilePath = path.resolve(inputFilePath);
    const resolvedOutputFilePath = path.resolve(outputFilePath);

    if (resolvedInputFilePath === resolvedOutputFilePath) {
        throw new Error('convertToJPG: inputFilePath and outputFilePath must be different');
    }

    const inputExtension = path.extname(resolvedInputFilePath).toLowerCase();
    const outputExtension = path.extname(resolvedOutputFilePath).toLowerCase();

    if (!SUPPORTED_SOURCE_EXTENSIONS.has(inputExtension)) {
        throw new Error(
            `convertToJPG: unsupported input file type "${inputExtension}". Supported types: ${Array.from(
                SUPPORTED_SOURCE_EXTENSIONS
            ).join(', ')}`
        );
    }

    if (!JPG_EXTENSIONS.has(outputExtension)) {
        throw new Error('convertToJPG: outputFilePath must end with .jpg or .jpeg');
    }

    const inputStats = await fs.promises.stat(resolvedInputFilePath).catch(() => null);

    if (!inputStats || !inputStats.isFile()) {
        throw new Error(`convertToJPG: input file not found: ${resolvedInputFilePath}`);
    }

    const outputFolder = path.dirname(resolvedOutputFilePath);
    await fs.promises.mkdir(outputFolder, { recursive: true });

    await execFileAsync('sips', [
        '-s',
        'format',
        'jpeg',
        '-s',
        'formatOptions',
        '100',
        resolvedInputFilePath,
        '--out',
        resolvedOutputFilePath,
    ]);

    const outputStats = await fs.promises.stat(resolvedOutputFilePath).catch(() => null);

    if (!outputStats || !outputStats.isFile()) {
        throw new Error(`convertToJPG: failed to create output file: ${resolvedOutputFilePath}`);
    }

    await restoreFileTimestamps(resolvedOutputFilePath, inputStats);

    return resolvedOutputFilePath;
};

module.exports = { convertToJPG };
