const fs = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const exifr = require('exifr');

function runMelvecExif(cmd, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });

        let stdout = '';
        let stderr = '';

        child.stdout.on('data', (chunk) => {
            stdout += chunk.toString();
        });

        child.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
        });

        child.on('error', reject);

        child.on('close', (code) => {
            let parsed = null;

            try {
                parsed = stdout ? JSON.parse(stdout) : null;
            } catch (_) {
                parsed = null;
            }

            resolve({
                code,
                stdout,
                stderr,
                parsed,
            });
        });
    });
}

async function assertMelvecExifResult(result, operation) {
    if (!result.parsed) {
        throw new Error(
            `melvec-exif ${operation} returned non-JSON output with code ${result.code}\n` +
                `stdout:\n${result.stdout}\n` +
                `stderr:\n${result.stderr}`,
        );
    }

    if (result.parsed.status !== 'success') {
        throw new Error(
            `melvec-exif ${operation} failed with code ${result.code}\n` +
                JSON.stringify(result.parsed, null, 2) +
                `\nstderr:\n${result.stderr}`,
        );
    }
}

function toExifDateString(value) {
    if (!value) return null;

    if (value instanceof Date) {
        const pad = (part) => String(part).padStart(2, '0');
        return `${value.getFullYear()}:${pad(value.getMonth() + 1)}:${pad(value.getDate())} ${pad(value.getHours())}:${pad(
            value.getMinutes(),
        )}:${pad(value.getSeconds())}`;
    }

    const match = String(value).match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
    if (!match) return null;

    return `${match[1]}:${match[2]}:${match[3]} ${match[4]}:${match[5]}:${match[6]}`;
}

async function readExifrContentCreationDate(imagePath) {
    const tags = await exifr.parse(imagePath, ['DateTimeOriginal', 'DateTimeDigitized', 'DateTime']);

    return {
        raw: tags || null,
        value:
            toExifDateString(tags?.DateTimeOriginal) ||
            toExifDateString(tags?.DateTimeDigitized) ||
            toExifDateString(tags?.DateTime) ||
            null,
    };
}

async function testMelvecExif({
    imagePath,
    value = '2024:01:02 03:04:05',
    melvecExifPath = path.join(__dirname, '../../bin/mac', process.arch, 'melvec-exif'),
    keepTempFile = false,
} = {}) {
    if (!imagePath) {
        throw new Error('Missing required parameter: imagePath');
    }

    const parsedPath = path.parse(imagePath);
    const tempImagePath = path.join(parsedPath.dir, `${parsedPath.name}.melvec-exif-test${parsedPath.ext}`);

    await fs.copyFile(imagePath, tempImagePath);

    try {
        const readBefore = await runMelvecExif(melvecExifPath, ['read', '--file', tempImagePath, '--key', 'content-creation-date']);

        const writeResult = await runMelvecExif(melvecExifPath, [
            'write',
            '--file',
            tempImagePath,
            '--key',
            'content-creation-date',
            '--value',
            value,
        ]);
        await assertMelvecExifResult(writeResult, 'write');

        const readAfter = await runMelvecExif(melvecExifPath, ['read', '--file', tempImagePath, '--key', 'content-creation-date']);
        await assertMelvecExifResult(readAfter, 'read-after-write');

        const actualValue = readAfter.parsed?.data?.value;
        if (actualValue !== value) {
            throw new Error(`melvec-exif verification failed. Expected ${value}, got ${actualValue || 'null'}`);
        }

        const exifrAfter = await readExifrContentCreationDate(tempImagePath);
        if (exifrAfter.value !== value) {
            throw new Error(
                `exifr verification failed. Expected ${value}, got ${exifrAfter.value || 'null'}\n` +
                    JSON.stringify(exifrAfter.raw, null, 2),
            );
        }

        return {
            tempImagePath,
            readBefore,
            writeResult,
            readAfter,
            exifrAfter,
        };
    } finally {
        if (!keepTempFile) {
            await fs.rm(tempImagePath, { force: true });
        }
    }
}

module.exports = {
    runMelvecExif,
    testMelvecExif,
};

if (require.main === module) {
    const TEST_IMAGE_PATH = '';
    const TEST_CONTENT_CREATION_DATE = '2024:01:03 03:04:05';
    const TEST_MELVEC_EXIF_PATH = path.join(__dirname, '../../bin/mac', process.arch, 'melvec-exif');
    const KEEP_TEMP_FILE = true;

    testMelvecExif({
        imagePath: TEST_IMAGE_PATH,
        value: TEST_CONTENT_CREATION_DATE,
        melvecExifPath: TEST_MELVEC_EXIF_PATH,
        keepTempFile: KEEP_TEMP_FILE,
    })
        .then((result) => {
            console.log(
                JSON.stringify(
                    {
                        status: 'success',
                        tempImagePath: result.tempImagePath,
                        readBefore: result.readBefore.parsed,
                        writeResult: result.writeResult.parsed,
                        readAfter: result.readAfter.parsed,
                        exifrAfter: result.exifrAfter,
                    },
                    null,
                    2,
                ),
            );
        })
        .catch((error) => {
            console.error(error);
            process.exit(1);
        });
}
