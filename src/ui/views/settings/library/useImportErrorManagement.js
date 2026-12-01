import { useEffect, useMemo, useRef, useState } from 'react';
import { importErrorActions } from '__constants/libraryManagement';
import ipcChannels from '__constants/ipcChannels';
import mainThreadEvents from '__events/mainThreadEvents';

/**
 * Manages import-error data and user actions for the Import Error Management UI.
 *
 * Responsibilities:
 * - loads unresolved import errors from the main process
 * - tracks quick action state for delete/ignore-style actions
 * - starts long-running convert/import actions separately from quick actions
 * - lazily subscribes to convert/import progress events after the first convert/import request
 * - exposes per-error convert/import progress for row-level UI state
 *
 * @returns {Object} Import-error state and action handlers for ImportErrorManagement.
 */
const useImportErrorManagement = () => {
    const [importErrors, setImportErrors] = useState([]);
    const [isLoading, setIsLoading] = useState(false);
    const [actionInProgressId, setActionInProgressId] = useState('');
    const [isBatchActionInProgress, setIsBatchActionInProgress] = useState(false);
    const [convertAndImportInProgressId, setConvertAndImportInProgressId] = useState('');
    const [convertAndImportStatusById, setConvertAndImportStatusById] = useState({});
    const [errorMessage, setErrorMessage] = useState('');
    const isListeningToConvertAndImportRef = useRef(false);

    const pendingImportErrors = useMemo(() => importErrors.filter((item) => item.actioned !== true), [importErrors]);

    /**
     * Loads unresolved import-error records from the main process.
     *
     * Updates local loading/error state and replaces the current import-error list when
     * the request succeeds.
     *
     * @returns {Promise<void>}
     */
    const loadImportErrors = async () => {
        setIsLoading(true);
        setErrorMessage('');

        try {
            const response = await window.api.getImportErrors();
            if (response?.status === 'success') {
                setImportErrors(response.data || []);
            } else {
                setErrorMessage(response?.message || 'Failed to load import errors.');
            }
        } catch (error) {
            setErrorMessage(error.message || 'Failed to load import errors.');
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => {
        loadImportErrors();

        return () => {
            if (isListeningToConvertAndImportRef.current) {
                window.api.stop(ipcChannels.EVENT_STREAM, handleConvertAndImportStream);
                isListeningToConvertAndImportRef.current = false;
            }
        };
    }, []);

    /**
     * Handles convert/import progress updates emitted by the main process.
     *
     * Updates `convertAndImportStatusById` by import-error id. Terminal statuses also
     * clear the active convert/import marker and reload the import-error list so UI state
     * reflects changes such as `resolutionStatus: convertedAndImported`.
     *
     * @param {{event: string, data?: Object}} stream Event stream payload from ipcChannels.EVENT_STREAM.
     * @returns {void}
     */
    const handleConvertAndImportStream = (stream) => {
        if (stream.event !== mainThreadEvents.ON_IMPORT_ERROR_CONVERT_AND_IMPORT_PROCESS) return;

        const update = stream.data || {};
        if (!update.errorId) return;

        setConvertAndImportStatusById((currentStatusById) => ({
            ...currentStatusById,
            [update.errorId]: update,
        }));

        if (['complete', 'error', 'stopped'].includes(update.status)) {
            setConvertAndImportInProgressId('');
            loadImportErrors();
        }
    };

    /**
     * Lazily subscribes to convert/import progress events.
     *
     * The subscription is created only after the first convert/import request so the
     * settings screen does not listen to global event-stream traffic unnecessarily.
     *
     * @returns {void}
     */
    const startListeningToConvertAndImport = () => {
        if (isListeningToConvertAndImportRef.current) return;

        window.api.receive(ipcChannels.EVENT_STREAM, handleConvertAndImportStream);
        isListeningToConvertAndImportRef.current = true;
    };

    /**
     * Starts a long-running convert/import workflow for one import-error item.
     *
     * The actual progress state comes from backend stream events; this function only marks
     * the row as active immediately and sends the start request through IPC.
     *
     * @param {Object} importError Import-error record to convert and import.
     * @returns {Promise<void>}
     */
    const startConvertAndImportMedia = async (importError) => {
        startListeningToConvertAndImport();
        setConvertAndImportInProgressId(importError.id);
        setErrorMessage('');

        try {
            const response = await window.api.startConvertAndImportMedia({
                importError,
            });

            if (response?.status !== 'success') {
                setErrorMessage(response?.message || 'Failed to convert and import media.');
                return;
            }

            await loadImportErrors();
        } catch (error) {
            setErrorMessage(error.message || 'Failed to convert and import media.');
        } finally {
            setConvertAndImportInProgressId('');
        }
    };

    /**
     * Runs a user-selected import-error action.
     *
     * Quick actions such as delete and ignore use `window.api.actionImportError`. The
     * convert/import action is routed to `startConvertAndImportMedia` because it can take
     * time and reports progress separately through the event stream.
     *
     * @param {Object} importError Import-error record being actioned.
     * @param {string} action Action value from importErrorActions.
     * @returns {Promise<void>}
     */
    const actionImportError = async (importError, action) => {
        if (action === importErrorActions.CONVERT_THEN_IMPORT) {
            return startConvertAndImportMedia(importError);
        }

        if (action === importErrorActions.IGNORE) {
            window.alert(
                'This file will be moved to the _melvec_ignored_ folder inside your library root. Please review that folder if you need the file later.',
            );
        }

        if (action === importErrorActions.DELETE_UNIMPORTED_FILE) {
            const shouldDelete = window.confirm('This will delete the unimported file and cannot be undone. Do you want to continue?');
            if (!shouldDelete) return;
        }

        setActionInProgressId(importError.id);
        setErrorMessage('');

        try {
            const response = await window.api.actionImportError({
                errorId: importError.id,
                action,
            });

            if (response?.status !== 'success') {
                setErrorMessage(response?.message || 'Failed to action import error.');
                return;
            }

            await loadImportErrors();
        } catch (error) {
            setErrorMessage(error.message || 'Failed to action import error.');
        } finally {
            setActionInProgressId('');
        }
    };

    const deleteAllDuplicateToImport = async () => {
        const shouldDelete = window.confirm('This will delete all duplicate import-error files and cannot be undone. Do you want to continue?');
        if (!shouldDelete) return;

        setIsBatchActionInProgress(true);
        setErrorMessage('');

        try {
            const response = await window.api.deleteAllDuplicateImportErrorFiles();
            if (response?.status !== 'success') {
                setErrorMessage(response?.message || 'Failed to delete duplicate import-error files.');
                return;
            }

            await loadImportErrors();
        } catch (error) {
            setErrorMessage(error.message || 'Failed to delete duplicate import-error files.');
        } finally {
            setIsBatchActionInProgress(false);
        }
    };

    const ignoreAllImportErrorFiles = async () => {
        const shouldIgnore = window.confirm(
            'This will move all import-error files to the _melvec_ignored_ folder inside your library root. Do you want to continue?',
        );
        if (!shouldIgnore) return;

        setIsBatchActionInProgress(true);
        setErrorMessage('');

        try {
            const response = await window.api.ignoreAllImportErrors();
            if (response?.status !== 'success') {
                setErrorMessage(response?.message || 'Failed to ignore import-error files.');
                return;
            }

            await loadImportErrors();
        } catch (error) {
            setErrorMessage(error.message || 'Failed to ignore import-error files.');
        } finally {
            setIsBatchActionInProgress(false);
        }
    };

    return {
        importErrors,
        pendingImportErrors,
        isLoading,
        actionInProgressId,
        isBatchActionInProgress,
        convertAndImportInProgressId,
        convertAndImportStatusById,
        errorMessage,
        loadImportErrors,
        actionImportError,
        deleteAllDuplicateToImport,
        ignoreAllImportErrorFiles,
        startConvertAndImportMedia,
    };
};

export default useImportErrorManagement;
