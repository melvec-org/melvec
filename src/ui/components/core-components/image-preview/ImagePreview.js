import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import style from './ImagePreview.css';
import Button from '../button/Button';
import FullscreenImagePreview from './FullscreenImagePreview';
import IconButton from '../icon-button/IconButton';

const ImagePreview = forwardRef(
    ({ src, alt, onLoad, onContextMenu, isNsfw = false, hideNsfwContent = false, onLoadError = undefined, openPreview = false }, ref) => {
        const [isRevealed, setIsRevealed] = useState(false);
        const imageRef = useRef(null);
        const [loadingError, setLoadingError] = useState(false);
        const [isFullscreenPreviewOpen, setIsFullscreenPreviewOpen] = useState(false);
        const [renderedSrc, setRenderedSrc] = useState(src);
        const [isRotating, setIsRotating] = useState(false);

        const shouldHideContent = Boolean(isNsfw && hideNsfwContent && !isRevealed);

        useImperativeHandle(ref, () => ({
            reveal: () => setIsRevealed(true),
            element: imageRef.current,
        }));

        useEffect(() => {
            if (src) {
                setRenderedSrc(src);
                setIsRevealed(false);
                setLoadingError(false);
                setIsFullscreenPreviewOpen(false);
                setIsRotating(false);
            }
        }, [src]);

        useEffect(() => {
            if (openPreview && !loadingError && src && !shouldHideContent) {
                setIsFullscreenPreviewOpen(true);
            }
        }, [openPreview, loadingError, shouldHideContent, src]);

        const handleReveal = (event) => {
            event.preventDefault();
            event.stopPropagation();
            setIsRevealed(true);
        };

        const handleOverlayContextMenu = (event) => {
            event.preventDefault();
            event.stopPropagation();
        };

        const onImagePreviewFailure = () => {
            setLoadingError(true);
            setTimeout(() => {
                if (typeof onLoadError === 'function') onLoadError();
            }, 10);
        };

        const openFullscreenPreview = (event) => {
            event.preventDefault();
            event.stopPropagation();

            if (!loadingError && src && !shouldHideContent) {
                setIsFullscreenPreviewOpen(true);
            }
        };

        const closeFullscreenPreview = () => {
            setIsFullscreenPreviewOpen(false);
        };

        const getCacheBustedSrc = (imagePath) => {
            const separator = imagePath.includes('?') ? '&' : '?';
            return `${imagePath}${separator}t=${Date.now()}`;
        };

        const rotatePreviewImage = async (event) => {
            event.preventDefault();
            event.stopPropagation();

            if (!src || shouldHideContent || loadingError || isRotating) return;

            setIsRotating(true);

            try {
                const response = await window.api.rotateImage(src, 90);

                if (response?.status === 'success') {
                    setRenderedSrc(getCacheBustedSrc(response.data || src));
                }
            } finally {
                setIsRotating(false);
            }
        };

        const wrapperClassName = shouldHideContent ? `${style.previewContainer} ${style.hiddenNsfw}` : style.previewContainer;
        const imageClassName = shouldHideContent ? `${style.previewImage} ${style.blurredImage}` : style.previewImage;

        return (
            <>
                <div className={wrapperClassName} onContextMenu={onContextMenu}>
                    {!loadingError && (
                        <>
                            <img
                                ref={imageRef}
                                src={renderedSrc}
                                alt={alt}
                                className={imageClassName}
                                onLoad={onLoad}
                                onError={onImagePreviewFailure}
                                onDoubleClick={openFullscreenPreview}
                            />
                            <div className={style.imagePreviewControls}>
                                <IconButton
                                    icon="rotate"
                                    overrideClass={style.imageControlButton}
                                    title="Rotate image"
                                    onClick={rotatePreviewImage}
                                    disabled={isRotating}
                                ></IconButton>
                                <IconButton
                                    icon="expand"
                                    overrideClass={style.imageControlButton}
                                    title="Large review"
                                    onClick={openFullscreenPreview}
                                ></IconButton>
                            </div>
                        </>
                    )}

                    {shouldHideContent && (
                        <div className={style.hiddenNsfwOverlay} onContextMenu={handleOverlayContextMenu}>
                            <div className={style.hiddenNsfwOverlayContent}>
                                <div className={style.hiddenNsfwLabel}>Sensitive content hidden</div>
                                <Button type="button" className={style.revealButton} onClick={handleReveal}>
                                    Reveal image
                                </Button>
                            </div>
                        </div>
                    )}
                </div>

                <FullscreenImagePreview isOpen={isFullscreenPreviewOpen} src={renderedSrc} alt={alt} onClose={closeFullscreenPreview} />
            </>
        );
    },
);

export default ImagePreview;
