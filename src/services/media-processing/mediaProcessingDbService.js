const serviceEventBus = require('../service-utils/serviceEventBus');
const interServiceEvents = require('../../events/interServiceEvents');
const { getDb } = require('../database/database');
const { getRelativeMediaPath, getAbsoluteMediaPath } = require('../service-utils/mediaPath');
const { getYearFromTime } = require('../service-utils/timeUtils');
const mediaTypes = require('../../constants/mediaTypes');

const mediaProcessingStatus = {
    FAILED: -1,
    PENDING: 0,
    DONE: 1,
};

let db = null;

const ensureDbInitialized = () => {
    if (!db) {
        throw new Error('Database not initialized. Call initializeDatabase first.');
    }

    return db;
};

const initializeDb = () => {
    db = getDb();

    serviceEventBus.subscribe(interServiceEvents.DATABASE_INITIALIZED, ({ db: newDb }) => {
        db = newDb;
    });
};

const validateMediaId = (mediaId) => {
    if (!mediaId) {
        throw new Error('mediaId is required');
    }
};

const validateMediaType = (mediaType) => {
    if (!mediaType) {
        throw new Error('mediaType is required');
    }
};

//======================= THUMBNAILS ========================================
const validateThumbnailStatus = (thumbnailStatus) => {
    if (!Object.values(mediaProcessingStatus).includes(thumbnailStatus)) {
        throw new Error('thumbnailStatus must be -1, 0, or 1');
    }
};

const getMediaProcessingStatusById = (mediaId) => {
    ensureDbInitialized();
    validateMediaId(mediaId);

    return (
        db
            .prepare(
                `
        SELECT media_id AS mediaId,
               media_type AS mediaType,
               thumbnail_status AS thumbnailStatus
        FROM media_processing_status
        WHERE media_id = ?
    `,
            )
            .get(mediaId) || null
    );
};

const getPendingThumbnailMedia = (limit = null) => {
    ensureDbInitialized();

    const hasLimit = Number.isInteger(limit) && limit > 0;
    const videoQueryLimit = hasLimit ? ' LIMIT ?' : '';

    const pendingVideos = db
        .prepare(
            `
        SELECT m.media_id AS mediaId,
               m.media_type AS mediaType,
               m.thumbnail_status AS thumbnailStatus,
               v.name,
               v.birthtimeMs,
               v.source,
               c.label AS collectionLabel
        FROM media_processing_status m
        INNER JOIN videos v ON v.id = m.media_id
        LEFT JOIN collections c ON c.id = v.collection_id
        WHERE m.thumbnail_status = ?
          AND m.media_type = ?${videoQueryLimit}
    `,
        )
        .all(...(hasLimit ? [mediaProcessingStatus.PENDING, mediaTypes.VIDEO, limit] : [mediaProcessingStatus.PENDING, mediaTypes.VIDEO]));

    const remainingLimit = hasLimit ? limit - pendingVideos.length : null;
    const shouldLoadImages = !hasLimit || remainingLimit > 0;
    const imageQueryLimit = hasLimit ? ' LIMIT ?' : '';

    const pendingImages = shouldLoadImages
        ? db
              .prepare(
                  `
        SELECT m.media_id AS mediaId,
               m.media_type AS mediaType,
               m.thumbnail_status AS thumbnailStatus,
               i.name,
               i.birthtimeMs,
               i.source,
               c.label AS collectionLabel
        FROM media_processing_status m
        INNER JOIN images i ON i.id = m.media_id
        LEFT JOIN collections c ON c.id = i.collection_id
        WHERE m.thumbnail_status = ?
          AND m.media_type = ?${imageQueryLimit}
    `,
              )
              .all(
                  ...(hasLimit
                      ? [mediaProcessingStatus.PENDING, mediaTypes.IMAGE, remainingLimit]
                      : [mediaProcessingStatus.PENDING, mediaTypes.IMAGE]),
              )
        : [];

    return [...pendingVideos, ...pendingImages].map((media) => {
        const isExternal = media.source === 'external';
        const relativePath = getRelativeMediaPath(getYearFromTime(media.birthtimeMs), media.collectionLabel, media.name, media.mediaId);

        return {
            mediaId: media.mediaId,
            mediaType: media.mediaType,
            thumbnailStatus: media.thumbnailStatus,
            mediaPath: isExternal ? media.name : getAbsoluteMediaPath(relativePath),
            isExternal,
        };
    });
};

const getPendingThumbnailCount = () => {
    ensureDbInitialized();

    const result = db
        .prepare(
            `
        SELECT COUNT(*) AS count
        FROM media_processing_status
        WHERE thumbnail_status = ?
        AND media_type != 'audio'
    `,
        )
        .get(mediaProcessingStatus.PENDING);

    return result?.count || 0;
};

const upsertMediaProcessingStatus = (mediaId, mediaType, thumbnailStatus = mediaProcessingStatus.PENDING) => {
    ensureDbInitialized();
    validateMediaId(mediaId);
    validateMediaType(mediaType);
    validateThumbnailStatus(thumbnailStatus);

    const stmt = db.prepare(`
        INSERT INTO media_processing_status (media_id, media_type, thumbnail_status)
        VALUES (?, ?, ?)
        ON CONFLICT(media_id) DO UPDATE SET
            media_type = excluded.media_type,
            thumbnail_status = excluded.thumbnail_status
    `);

    const result = stmt.run(mediaId, mediaType, thumbnailStatus);
    return result.changes > 0;
};

const upsertBatchMediaProcessingStatus = (mediaItems, thumbnailStatus = mediaProcessingStatus.PENDING) => {
    ensureDbInitialized();

    if (!Array.isArray(mediaItems) || mediaItems.length === 0) {
        return 0;
    }

    validateThumbnailStatus(thumbnailStatus);

    const stmt = db.prepare(`
        INSERT INTO media_processing_status (
            media_id,
            media_type,
            thumbnail_status
        )
        VALUES (?, ?, ?)
        ON CONFLICT(media_id) DO UPDATE SET
            media_type = excluded.media_type,
            thumbnail_status = excluded.thumbnail_status
    `);

    const upsertBatch = db.transaction((items) => {
        let totalChanges = 0;

        for (const { mediaId, mediaType } of items) {
            validateMediaId(mediaId);
            validateMediaType(mediaType);

            const result = stmt.run(mediaId, mediaType, thumbnailStatus);

            totalChanges += result.changes;
        }

        return totalChanges;
    });

    return upsertBatch(mediaItems);
};

const updateThumbnailStatus = (mediaId, thumbnailStatus) => {
    ensureDbInitialized();
    validateMediaId(mediaId);
    validateThumbnailStatus(thumbnailStatus);

    const result = db
        .prepare(
            `
        UPDATE media_processing_status
        SET thumbnail_status = ?
        WHERE media_id = ?
    `,
        )
        .run(thumbnailStatus, mediaId);

    return result.changes > 0;
};

const removeMediaProcessingStatus = (mediaId) => {
    ensureDbInitialized();
    validateMediaId(mediaId);

    const result = db
        .prepare(
            `
        DELETE FROM media_processing_status
        WHERE media_id = ?
    `,
        )
        .run(mediaId);

    return result.changes > 0;
};

module.exports = {
    mediaProcessingStatus,
    initializeDb,
    getMediaProcessingStatusById,
    getPendingThumbnailMedia,
    getPendingThumbnailCount,
    upsertMediaProcessingStatus,
    upsertBatchMediaProcessingStatus,
    updateThumbnailStatus,
    removeMediaProcessingStatus,
};
