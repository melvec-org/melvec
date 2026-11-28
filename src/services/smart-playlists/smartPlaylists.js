const serviceEventBus = require('../service-utils/serviceEventBus');
const interServiceEvents = require('../../events/interServiceEvents');
const debounce = require('../service-utils/debounce');

const { SMART_PLAYLIST_VIDEO_COUNTS } = require('../../configs/appConfig');
const deepEqual = require('../service-utils/deepEqual');
const sortByProp = require('../service-utils/sortByProp');
const { getVideoMetricsByVideoId } = require('../video-metrics/videoMetrics');
const smartPlaylistsDbService = require('./smartPlaylistsDbService');

const DEBOUNCE_DELAY = 2000;

// Echoes are ephemeral (recalculated daily from the video library) so they
// are never persisted — only the keys below are written to SQLite.
const PERSISTED_KEYS = [
    'leastPlayedVideos',
    'mostPlayedVideos',
    'mostSearchedVideos',
    'newlyAddedVideos',
    'recentlyPlayedVideos',
    'topRatedVideos',
];

const defaultSmartPlaylistData = {
    leastPlayedVideos: [],
    mostPlayedVideos: [],
    mostSearchedVideos: [],
    newlyAddedVideos: [],
    recentlyPlayedVideos: [],
    topRatedVideos: [],
    echoes: [],
};

let smartPlaylistData = {};

const updateSmartPlaylistDb = () => {
    const payload = {};
    for (const key of PERSISTED_KEYS) {
        payload[key] = smartPlaylistData[key] || [];
    }
    smartPlaylistsDbService.setPlaylists(payload);
};

const debouncedUpdateDb = debounce(updateSmartPlaylistDb, DEBOUNCE_DELAY);

/** =================== least played videos ==================*/
const updateLeastPlayedVideos = (videosArr = []) => {
    const topUnwatchVideos = videosArr.slice(0, SMART_PLAYLIST_VIDEO_COUNTS);

    if (!deepEqual(smartPlaylistData.leastPlayedVideos, topUnwatchVideos)) {
        smartPlaylistData.leastPlayedVideos = topUnwatchVideos;
        debouncedUpdateDb();
    }
    return smartPlaylistData.leastPlayedVideos;
};

const getLeastPlayedVideos = () => smartPlaylistData.leastPlayedVideos;

/** --================================== most played videos ================================-- */

const getMostPlayedVideos = () => smartPlaylistData.mostPlayedVideos || [];

const updateMostPlayedVideos = (videoArr = []) => {
    const sortedPlayedVideos = videoArr;

    const topPlayedVideos = sortedPlayedVideos.slice(0, SMART_PLAYLIST_VIDEO_COUNTS);

    if (!deepEqual(smartPlaylistData.mostPlayedVideos, topPlayedVideos)) {
        smartPlaylistData.mostPlayedVideos = topPlayedVideos;
        debouncedUpdateDb();
    }
    return smartPlaylistData.mostPlayedVideos;
};

/** ======================================= last played videos ============================== */

const getRecentlyPlayedVideos = () => smartPlaylistData.recentlyPlayedVideos.reverse();

const updateRecentlyPlayedVideos = (lastPlayedVideos = []) => {
    const capped = lastPlayedVideos.slice(0, SMART_PLAYLIST_VIDEO_COUNTS);
    smartPlaylistData.recentlyPlayedVideos = [...capped].reverse();

    debouncedUpdateDb();
};

/** ==================================== Newly added video ========================== */

const getNewlyAddedVideos = () => smartPlaylistData.newlyAddedVideos;

const updateNewlyAddedVideos = (videos = []) => {
    // Start from what is already persisted so incremental imports accumulate correctly
    const existingIds = smartPlaylistData.newlyAddedVideos || [];
    let newlyAddedVideos = existingIds.map((id) => ({ id, birthtimeMs: 0 }));

    videos = videos.map((item) => {
        return {
            id: item.id,
            birthtimeMs: item.birthtimeMs,
        };
    });

    for (let i = 0; i < videos.length; i++) {
        const item = videos[i];
        const isDuplicate = newlyAddedVideos.find((video) => video.id === item.id);
        if (isDuplicate === undefined) {
            const lastVideoBirthTime = newlyAddedVideos[newlyAddedVideos.length - 1]
                ? newlyAddedVideos[newlyAddedVideos.length - 1]['birthtimeMs']
                : 0;

            if (newlyAddedVideos.length < SMART_PLAYLIST_VIDEO_COUNTS || item.birthtimeMs > lastVideoBirthTime) {
                newlyAddedVideos.push(item);
                newlyAddedVideos = sortByProp(newlyAddedVideos, 'birthtimeMs');
                newlyAddedVideos = newlyAddedVideos.slice(0, SMART_PLAYLIST_VIDEO_COUNTS);
            }
        }
    }
    smartPlaylistData.newlyAddedVideos = newlyAddedVideos.map((item) => item.id);

    debouncedUpdateDb();
};

/** ========================= most searched videos ========================== */

const getMostSearchedVideos = () => smartPlaylistData.mostSearchedVideos;

const updateMostSearchedVideos = (searchStats = []) => {
    smartPlaylistData.mostSearchedVideos = searchStats.slice(0, SMART_PLAYLIST_VIDEO_COUNTS);
    debouncedUpdateDb();
};

/** ========================= top rated video ========================== */

const getTopRatedVideos = () => smartPlaylistData.topRatedVideos;

const updateTopRatedVideos = (videosArr = []) => {
    // Todo put the logic to find toprated ones
    smartPlaylistData.topRatedVideos = videosArr.slice(0, SMART_PLAYLIST_VIDEO_COUNTS);
    debouncedUpdateDb();
};

/** ========================= Echoes  */

// echoes are not to be stored, but kept in memory as they keep on changing on everyday basis
const getEchoes = () => smartPlaylistData.echoes;

/**
 *
 * Source: ISO 8601 week date system
 * @param {*} date
 * @returns
 */
const getWeekNumber = (date) => {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
};

const getTopNMostViewedVideos = (videos, n = 20) => {
    const videosWithMeta = videos
        .map((item) => {
            return {
                id: item,
                views: getVideoMetricsByVideoId(item)?.views || 0,
            };
        })
        .filter((item) => item.views > 0)
        .sort((a, b) => b.views - a.views)
        .map((item) => item.id);

    return videosWithMeta.slice(0, n);
};
const getEchoesMediaList = (videos, matchesPeriod) => {
    const echoesMap = new Map();

    for (const v of videos) {
        const birthDate = v.birthtimeMs ? new Date(v.birthtimeMs) : null;
        if (!birthDate) continue;

        const videoYear = birthDate.getFullYear();
        if (!matchesPeriod(birthDate, videoYear)) continue;

        if (!echoesMap.has(videoYear)) {
            echoesMap.set(videoYear, []);
        }
        echoesMap.get(videoYear).push(v.id);
    }

    return Array.from(echoesMap.entries())
        .sort((a, b) => b[0] - a[0])
        .map(([year, vids]) => ({ year, videos: getTopNMostViewedVideos(vids) }))
        .filter((item) => item.videos.length > 0);
};

const getEchoesMediaCount = (mediaList) => mediaList.reduce((count, item) => count + item.videos.length, 0);

const isPastYearEcho = (videoYear, currentYear) => videoYear < currentYear;

const isSameWeekEcho = (birthDate, videoYear, currentDate) => {
    const currentYear = currentDate.getFullYear();
    const currentWeekNumber = getWeekNumber(currentDate);

    return isPastYearEcho(videoYear, currentYear) && getWeekNumber(birthDate) === currentWeekNumber;
};

const isSameMonthEcho = (birthDate, videoYear, currentDate) => {
    const currentYear = currentDate.getFullYear();
    const currentMonth = currentDate.getMonth();

    return isPastYearEcho(videoYear, currentYear) && birthDate.getMonth() === currentMonth;
};

// this scans videos from previous years matching the current week, falling back to the current month
const populateEchoes = (videos = []) => {
    if (videos.length === 0) {
        smartPlaylistData.echoes = null;
        return null;
    }

    const currentDate = new Date();
    performance.mark('task-start');
    const weekMediaList = getEchoesMediaList(videos, (birthDate, videoYear) => isSameWeekEcho(birthDate, videoYear, currentDate));
    performance.mark('task-end');
    performance.measure('Custom Task', 'task-start', 'task-end');

    const echoes =
        getEchoesMediaCount(weekMediaList) >= 5
            ? { period: 'This Week', mediaList: weekMediaList }
            : {
                  period: 'This Month',
                  mediaList: getEchoesMediaList(videos, (birthDate, videoYear) => isSameMonthEcho(birthDate, videoYear, currentDate)),
              };

    smartPlaylistData.echoes = echoes.mediaList.length > 0 ? echoes : null;

    return smartPlaylistData.echoes;
};

const onVideoDelete = ({ videoId }) => {
    if (!videoId) return;
    // SQLite CASCADE already deleted the rows from smart_playlist_videos.
    // Just keep the in-memory cache consistent.
    for (const key of PERSISTED_KEYS) {
        smartPlaylistData[key] = (smartPlaylistData[key] || []).filter((id) => id !== videoId);
    }
    // TODO - fix in the object.
    smartPlaylistData.echoes = smartPlaylistData.echoes
        .map((group) => ({ ...group, videos: group.videos.filter((id) => id !== videoId) }))
        .filter((group) => group.videos.length > 0);
};

const initSmartPlaylistsService = () => {
    smartPlaylistsDbService.initializeDb();

    // Load persisted playlists from SQLite; fall back to empty arrays for any missing key
    const persisted = smartPlaylistsDbService.getAllPlaylists();
    smartPlaylistData = { ...defaultSmartPlaylistData, ...persisted };

    serviceEventBus.subscribe(interServiceEvents.IMPORT_FILE_SUCCESS, (data) => {
        if (!data.completedMediaStats || data.completedMediaStats.watchFolderId) {
            return;
        }

        updateNewlyAddedVideos([data.completedMediaStats]);
    });
    serviceEventBus.subscribe(interServiceEvents.REFRESH_VIDEO_LIBRARY, (videosArr) => {
        // updateRecentlyAddedVideos(videosArr);
    });

    serviceEventBus.subscribe(interServiceEvents.DELETE_VIDEO, onVideoDelete);
};

module.exports = {
    initSmartPlaylistsService,
    getLeastPlayedVideos,
    updateLeastPlayedVideos,

    // most played
    getMostPlayedVideos,
    updateMostPlayedVideos,

    //
    getRecentlyPlayedVideos,
    updateRecentlyPlayedVideos,

    // most searched video
    getMostSearchedVideos,
    updateMostSearchedVideos,

    // newly added video
    getNewlyAddedVideos,
    updateNewlyAddedVideos,

    // top rated video
    getTopRatedVideos,
    updateTopRatedVideos,

    populateEchoes,
    getEchoes,
};
