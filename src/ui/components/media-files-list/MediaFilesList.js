import React from 'react';
import Thumbnail from '../core-components/thumbnail/Thumbnail';
import style from './MediaFilesList.css';
import useMediaFilesList from './useMediaFilesList';
import { formatTime } from '__utils/timeUtils';
import mediaTypes from '__constants/mediaTypes';

/**
 * Renders a selectable list/grid of media items with keyboard navigation and bulk selection.
 *
 * Features:
 * - list and grid rendering modes
 * - arrow-key navigation
 * - enter-to-open behavior
 * - delete/backspace callback support
 * - remembers last selected item per list name
 * - triggers thumbnail regeneration when an image is missing
 * - bulk selection via Shift+Click or Shift+Arrow keys
 * - plain click or plain arrow key exits bulk mode
 * - Escape clears bulk selection
 *
 * @param {Object} props - Component props.
 * @param {Array<Object>} [props.list=[]] - Media items to render.
 * @param {'list'|'grid'} [props.view='list'] - Display mode.
 * @param {Function} props.onListItemClick - Called when an item is selected.
 * @param {Function} props.onListItemEnterPress - Called when Enter is pressed on an item.
 * @param {string} [props.listName=''] - Cache key used to remember last selected item for the list.
 * @param {boolean} [props.isExternal=false] - Whether items come from an external source path.
 * @param {Object} [props.selectedItem] - Optional currently selected item.
 * @param {Object} [props.searchSelectedItem] - Optional item selected from search/navigation and should be scrolled into view.
 * @param {Function} props.onMediaDelete - Called when Delete/Backspace is pressed. Receives a single id or array of ids in bulk mode.
 * @param {Function} [props.onBulkSelectionChange] - Called with an array of selected ids whenever bulk selection changes. Called with [] when bulk mode exits.
 * @returns {JSX.Element} Media files list UI.
 */
const MediaFilesList = ({
    list = [],
    view = 'list',
    onListItemClick,
    onListItemEnterPress,
    listName = '',
    isExternal = false,
    selectedItem,
    searchSelectedItem,
    onMediaDelete,
    onBulkSelectionChange,
}) => {
    const {
        stateContext,
        listRef,
        selectedItemId,
        isBulkMode,
        selectedIds,
        isItemSelected,
        extendBulkSelection,
        listItemClickHandler,
        onListItemKeyDown,
        onMediaItemContextMenu,
        onImageLoadError,
        handleKeyUp,
        onListClick,
    } = useMediaFilesList({
        list,
        view,
        onListItemClick,
        onListItemEnterPress,
        listName,
        isExternal,
        selectedItem,
        searchSelectedItem,
        onMediaDelete,
        onBulkSelectionChange,
    });

    const getClassName = (item) => `${style.fileListItem}${isItemSelected(item) ? ` ${style.selectedFileListItem}` : ''}`;

    return (
        <ul ref={listRef} className={`${style.mediaFilesList} ${style[view]}`} onKeyUp={handleKeyUp} onClick={onListClick}>
            {list.map((item, i) => {
                if (!item) return null;

                return (
                    <li
                        key={`${item.id}_${i}`}
                        data-id={item.id}
                        className={getClassName(item)}
                        onClick={(e) => {
                            if (e.shiftKey) {
                                extendBulkSelection(item);
                            } else {
                                listItemClickHandler(item);
                            }
                        }}
                        onKeyDown={(e) => onListItemKeyDown(e, item.id)}
                        onContextMenu={(e) => onMediaItemContextMenu(e, item)}
                        tabIndex={isBulkMode ? (selectedIds.has(item.id) ? 0 : -1) : item.id === selectedItemId ? 0 : -1}
                        inactive={item.disabled ? '1' : '0'}
                    >
                        {view === 'grid' && (
                            <Thumbnail
                                isNsfw={item.isNsfw}
                                hideNsfwContent={Boolean(stateContext?.userPreferences?.hideNsfwContent)}
                                url={item.thumbnailURL}
                                onError={() => onImageLoadError(item)}
                                previewPath={item?.previewPath}
                                mediaType={item.mediaType}
                                showVideoPreviewOnHover={Boolean(stateContext?.userPreferences?.showVideoPreviewOnHover)}
                            />
                        )}
                        <div className={style.fileName}>{item.name}</div>
                        {(item.mediaType === mediaTypes.VIDEO || item.mediaType === mediaTypes.AUDIO) && (
                            <div className={style.metaData}>{formatTime(item.duration)}</div>
                        )}
                    </li>
                );
            })}
        </ul>
    );
};

export default MediaFilesList;
