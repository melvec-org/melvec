import React from 'react';
import Button from '__components/core-components/button/Button';
import IconButton from '__components/core-components/icon-button/IconButton';
import PaginatedList from '__components/core-components/paginated-list/PaginatedList';
import {
    importErrorActions,
    importErrorActionLabels,
    importErrorLabels,
    importErrorResolutionStatuses,
    importErrorTypes,
} from '__constants/libraryManagement';
import useImportErrorManagement from './useImportErrorManagement';
import style from './ImportErrorManagement.css';
import formStyles from '__styles/forms.css';
import {
    HeaderControlBar,
    HeaderControlBarLeft,
    HeaderControlBarRight,
} from '__components/core-components/header-control-bar/HeaderControlBar';
import {
    ContextualActionButton,
    ContextualActionControl,
} from '__components/core-components/contextual-action-control/ContextualActionControl';

const ImportErrorManagement = () => {
    const {
        importErrors,
        pendingImportErrors,
        isLoading,
        actionInProgressId,
        isBatchActionInProgress,
        convertAndImportInProgressId,
        convertAndImportStatusById,
        errorMessage,
        actionImportError,
        deleteAllDuplicateToImport,
        ignoreAllImportErrorFiles,
    } = useImportErrorManagement();

    const getFileNameFromPath = (filePath = '') => filePath.split('/').pop();

    const showImportErrorDetails = (importError) => {
        if (importError.existingLibraryPath) {
            window.api.showItemInFolder(importError.existingLibraryPath);
        }
    };

    const getImportErrorStatusMessage = (importError) => {
        const convertAndImportStatus = convertAndImportStatusById[importError.id];

        if (convertAndImportStatus?.progress?.message) {
            return convertAndImportStatus.progress.message;
        }

        if (importError.resolutionStatus === importErrorResolutionStatuses.CONVERTED_AND_IMPORTED) {
            return 'Converted and imported. You can delete the original file when ready.';
        }

        return '';
    };

    const renderDescription = (importError) => {
        const statusMessage = getImportErrorStatusMessage(importError);

        if (statusMessage) {
            return <div className="secondaryInfo">{statusMessage}</div>;
        }

        if (importError.errorType === importErrorTypes.DUPLICATE && importError.existingLibraryPath) {
            return (
                <div className="secondaryInfo">
                    Duplicate of: {getFileNameFromPath(importError.existingLibraryPath)}{' '}
                    <IconButton
                        icon="reveal"
                        title="View orginal library media file path"
                        overrideClass={style.revealIcon}
                        onClick={() => showImportErrorDetails(importError)}
                    />
                </div>
            );
        }

        return <div className="secondaryInfo">{importError.description}</div>;
    };

    const renderActionButtons = (importError) => {
        if (importError.actioned === true) {
            return 'Actioned';
        }

        const isActionInProgress = actionInProgressId === importError.id || convertAndImportInProgressId === importError.id;
        const isConvertedAndImported = importError.resolutionStatus === importErrorResolutionStatuses.CONVERTED_AND_IMPORTED;

        return (
            <div className={style.actionButtons}>
                {importError.recommendedAction && (
                    <Button
                        onClick={() => actionImportError(importError, importError.recommendedAction)}
                        disabled={isActionInProgress}
                        processing={isActionInProgress}
                    >
                        {importErrorActionLabels[importError.recommendedAction] || importError.recommendedAction}
                    </Button>
                )}
                {!isConvertedAndImported && (
                    <Button onClick={() => actionImportError(importError, importErrorActions.IGNORE)} disabled={isActionInProgress}>
                        Ignore
                    </Button>
                )}
            </div>
        );
    };

    if (isLoading) {
        return <p>Loading import errors...</p>;
    }

    const showImportErroredFilePath = (path) => {
        window.api.showItemInFolder(path);
    };

    const hasDuplicateImportErrors = pendingImportErrors.some((importError) => importError.errorType === importErrorTypes.DUPLICATE);

    return (
        <div className={formStyles.formSection}>
            <HeaderControlBar>
                <HeaderControlBarLeft>
                    <h3>Import Errors</h3>
                    <p>{pendingImportErrors.length} files could not be imported.</p>
                </HeaderControlBarLeft>
                <HeaderControlBarRight>
                    <ContextualActionControl>
                        {hasDuplicateImportErrors && (
                            <ContextualActionButton onClick={() => !isBatchActionInProgress && deleteAllDuplicateToImport()}>
                                {isBatchActionInProgress ? 'Processing...' : 'Delete all duplicates'}
                            </ContextualActionButton>
                        )}
                        <ContextualActionButton onClick={() => !isBatchActionInProgress && ignoreAllImportErrorFiles()}>
                            {isBatchActionInProgress ? 'Processing...' : 'Ignore all'}
                        </ContextualActionButton>
                    </ContextualActionControl>
                </HeaderControlBarRight>
            </HeaderControlBar>

            {errorMessage && <p style={{ color: 'var(--error-color)' }}>{errorMessage}</p>}
            {importErrors.length === 0 ? (
                <p>No import errors found.</p>
            ) : (
                <PaginatedList items={importErrors} pageSize={5}>
                    {(visibleImportErrors) => (
                        <ul className={style.importErrorListContainer}>
                            {visibleImportErrors.map((importError) => (
                                <li key={importError.id} className={style.importErrorListItem}>
                                    <div className={style.errorDetails}>
                                        <span className={style.mediaType}>{importError.mediaType}</span> :{' '}
                                        <strong>{importErrorLabels[importError.errorType] || importError.errorType}</strong>
                                        <div title={importError.path} className={style.errorFileName}>
                                            {importError.filename}
                                            <IconButton
                                                icon="reveal"
                                                overrideClass={style.revealIcon}
                                                title="View duplicate file in finder"
                                                onClick={() => showImportErroredFilePath(importError.path)}
                                            />
                                        </div>
                                        {renderDescription(importError)}
                                    </div>

                                    <div className={style.actionControl}>{renderActionButtons(importError)}</div>
                                </li>
                            ))}
                        </ul>
                    )}
                </PaginatedList>
            )}
        </div>
    );
};

export default ImportErrorManagement;
