import { useCallback, useEffect, useMemo, useState } from 'react';
import keyCodes from '__constants/keyCodes';

export const getClampedTreeItemIndex = (treeItems, activeTreeItemId, offset) => {
    if (!Array.isArray(treeItems) || treeItems.length === 0) return -1;

    const currentIndex = treeItems.findIndex((item) => item.id === activeTreeItemId);
    const safeCurrentIndex = currentIndex === -1 ? (offset > 0 ? -1 : treeItems.length) : currentIndex;

    return Math.min(Math.max(safeCurrentIndex + offset, 0), treeItems.length - 1);
};

const useTreeControl = ({
    treeItems = [],
    defaultActiveTreeItemId = null,
    onActivate = () => {},
    onExpand = () => {},
    onCollapse = () => {},
} = {}) => {
    const [activeTreeItemId, setActiveTreeItemId] = useState(null);

    const activeTreeItem = useMemo(
        () => treeItems.find((item) => item.id === activeTreeItemId) || null,
        [activeTreeItemId, treeItems],
    );

    useEffect(() => {
        if (activeTreeItemId !== null && !treeItems.some((item) => item.id === activeTreeItemId)) {
            setActiveTreeItemId(null);
        }
    }, [activeTreeItemId, treeItems]);

    const moveActiveTreeItem = useCallback(
        (offset) => {
            if (!activeTreeItem?.id && defaultActiveTreeItemId) {
                setActiveTreeItemId(defaultActiveTreeItemId);
                return;
            }

            const nextIndex = getClampedTreeItemIndex(treeItems, activeTreeItem?.id, offset);
            if (nextIndex === -1) return;

            setActiveTreeItemId(treeItems[nextIndex].id);
        },
        [activeTreeItem?.id, defaultActiveTreeItemId, treeItems],
    );

    const handleTreeKeyDown = useCallback(
        (event) => {
            switch (event.key) {
                case keyCodes.ARROW_DOWN:
                    event.preventDefault();
                    moveActiveTreeItem(1);
                    break;
                case keyCodes.ARROW_UP:
                    event.preventDefault();
                    moveActiveTreeItem(-1);
                    break;
                case keyCodes.ARROW_RIGHT:
                    if (activeTreeItem?.canExpand && !activeTreeItem.isExpanded) {
                        event.preventDefault();
                        onExpand(activeTreeItem, event);
                    }
                    break;
                case keyCodes.ARROW_LEFT:
                    if (activeTreeItem?.parentId) {
                        event.preventDefault();
                        setActiveTreeItemId(activeTreeItem.parentId);
                    } else if (activeTreeItem?.canExpand && activeTreeItem.isExpanded) {
                        event.preventDefault();
                        onCollapse(activeTreeItem, event);
                    }
                    break;
                case keyCodes.ENTER:
                case keyCodes.SPACE:
                    event.preventDefault();
                    onActivate(activeTreeItem, event);
                    break;
                default:
                    break;
            }
        },
        [activeTreeItem, moveActiveTreeItem, onActivate, onCollapse, onExpand, treeItems],
    );

    const handleTreeFocus = useCallback(() => {
        if (defaultActiveTreeItemId) {
            setActiveTreeItemId(defaultActiveTreeItemId);
        }
    }, [defaultActiveTreeItemId]);

    const handleTreeBlur = useCallback(() => {
        setActiveTreeItemId(null);
    }, []);

    return {
        activeTreeItem,
        activeTreeItemId,
        handleTreeBlur,
        handleTreeFocus,
        handleTreeKeyDown,
        setActiveTreeItemId,
    };
};

export default useTreeControl;
