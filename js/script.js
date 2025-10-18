document.addEventListener('DOMContentLoaded', () => {
    const dropZone = document.getElementById('dropZone');
    const fileInput = document.getElementById('fileInput');
    const settingsPanel = document.getElementById('settingsPanel');
    const previewContainer = document.getElementById('previewContainer');
    const originalPreview = document.getElementById('originalPreview');
    const compressedPreview = document.getElementById('compressedPreview');
    const originalSize = document.getElementById('originalSize');
    const compressedSize = document.getElementById('compressedSize');
    const qualitySlider = document.getElementById('quality');
    const qualityValue = document.getElementById('qualityValue');
    const downloadBtn = document.getElementById('downloadBtn');
    const downloadArea = document.getElementById('downloadArea');
    const feedback = document.getElementById('feedback');

    const SUPPORTED_MIME = new Set(['image/jpeg', 'image/png']);
    const MIME_EXTENSION_MAP = {
        'image/jpeg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp'
    };
    const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB
    const LARGE_FILE_SIZE_THRESHOLD = 20 * 1024 * 1024; // 20 MB
    const MAX_DIMENSION = 6000; // px
    const MAX_PIXELS = 32 * 1024 * 1024; // 32 MP
    const DEFAULT_QUALITY = 80;
    const MIN_QUALITY = 1;
    const MAX_QUALITY = 100;
    const QUALITY_DEBOUNCE = 160;

    const state = {
        currentFile: null,
        originalType: null,
        originalUrl: null,
        originalDimensions: { width: 0, height: 0 },
        compressedUrl: null,
        compressedBlobSize: 0,
        outputType: null,
        currentQuality: DEFAULT_QUALITY,
        compressionToken: 0,
        compressionTimeout: null,
        processing: false
    };

    updateQualityDisplay(state.currentQuality);
    qualitySlider.disabled = true;
    toggleWorkspace(false);
    updateDownloadButton();
    updateFeedback('拖拽或点击上传 PNG / JPG 图片，单个文件不超过 50 MB。', 'info');

    dropZone.addEventListener('click', handleUploadClick);
    dropZone.addEventListener('keydown', handleUploadKeyDown);
    dropZone.addEventListener('dragenter', handleDragEnter);
    dropZone.addEventListener('dragover', handleDragOver);
    dropZone.addEventListener('dragleave', handleDragLeave);
    dropZone.addEventListener('drop', handleDrop);
    fileInput.addEventListener('change', handleFileInputChange);
    qualitySlider.addEventListener('input', handleQualityInput);
    downloadBtn.addEventListener('click', handleDownloadClick);
    window.addEventListener('beforeunload', cleanupResources);
    window.addEventListener('pagehide', cleanupResources);

    function handleUploadClick() {
        if (state.processing) {
            updateFeedback('正在处理当前图片，请稍候…', 'warning');
            return;
        }
        fileInput.click();
    }

    function handleUploadKeyDown(event) {
        if (state.processing) {
            return;
        }
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
            event.preventDefault();
            fileInput.click();
        }
    }

    function handleDragEnter(event) {
        event.preventDefault();
        if (state.processing) {
            event.dataTransfer.dropEffect = 'none';
            return;
        }
        dropZone.classList.add('is-dragover');
        event.dataTransfer.dropEffect = 'copy';
    }

    function handleDragOver(event) {
        event.preventDefault();
        if (state.processing) {
            event.dataTransfer.dropEffect = 'none';
            return;
        }
        dropZone.classList.add('is-dragover');
        event.dataTransfer.dropEffect = 'copy';
    }

    function handleDragLeave(event) {
        event.preventDefault();
        if (!event.relatedTarget || !dropZone.contains(event.relatedTarget)) {
            dropZone.classList.remove('is-dragover');
        }
    }

    function handleDrop(event) {
        event.preventDefault();
        dropZone.classList.remove('is-dragover');
        if (state.processing) {
            updateFeedback('正在处理当前图片，请稍候…', 'warning');
            return;
        }
        const files = extractFiles(event.dataTransfer);
        if (!files.length) {
            updateFeedback('未检测到有效的图片文件。', 'warning');
            return;
        }
        processIncomingFile(files[0]);
    }

    function handleFileInputChange(event) {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        if (!files.length) {
            return;
        }
        if (state.processing) {
            updateFeedback('正在处理当前图片，请稍候…', 'warning');
            return;
        }
        processIncomingFile(files[0]);
    }

    function handleQualityInput(event) {
        const newQuality = clampQuality(event.target.value);
        updateQualityDisplay(newQuality);
        if (!state.currentFile) {
            return;
        }
        scheduleCompression(QUALITY_DEBOUNCE);
    }

    function handleDownloadClick(event) {
        event.preventDefault();
        if (downloadBtn.disabled || !state.compressedUrl || !state.currentFile) {
            return;
        }
        triggerDownload();
    }

    function triggerDownload() {
        const link = document.createElement('a');
        link.href = state.compressedUrl;
        link.download = generateDownloadFileName(state.currentFile, state.outputType);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }

    function processIncomingFile(file) {
        const validation = validateFile(file);
        if (!validation.valid) {
            updateFeedback(validation.message, 'error');
            return;
        }

        clearPendingCompression();
        state.currentFile = file;
        state.originalType = validation.mime;
        state.originalDimensions = { width: 0, height: 0 };
        state.currentQuality = clampQuality(state.currentQuality || DEFAULT_QUALITY);
        qualitySlider.disabled = false;

        if (state.originalUrl) {
            revokeUrl(state.originalUrl);
        }
        state.originalUrl = URL.createObjectURL(file);
        originalPreview.src = state.originalUrl;
        originalPreview.alt = '原始图片预览';
        originalSize.textContent = formatFileSize(file.size);

        resetCompressedResult();
        toggleWorkspace(true);
        updateQualityDisplay(state.currentQuality);
        if (validation.warning) {
            updateFeedback(validation.warning, 'warning');
        } else {
            updateFeedback('正在准备压缩，请稍候…', 'info');
        }
        scheduleCompression(0);
    }

    function validateFile(file) {
        if (!file) {
            return { valid: false, message: '未选择文件。' };
        }
        if (file.size === 0) {
            return { valid: false, message: '文件大小为 0，无法处理。' };
        }
        const inferredMime = detectMimeType(file);
        if (!SUPPORTED_MIME.has(inferredMime)) {
            return { valid: false, message: '仅支持 JPG 或 PNG 格式的图片。' };
        }
        if (file.size > MAX_FILE_SIZE) {
            return { valid: false, message: `文件体积超过 ${formatFileSize(MAX_FILE_SIZE)}，请压缩后再试。` };
        }
        const warning = file.size > LARGE_FILE_SIZE_THRESHOLD
            ? `文件较大（${formatFileSize(file.size)}），压缩过程可能需要更多时间，请耐心等待。`
            : '';
        return { valid: true, mime: inferredMime, warning };
    }

    function detectMimeType(file) {
        if (file.type && SUPPORTED_MIME.has(file.type)) {
            return file.type;
        }
        const name = (file.name || '').toLowerCase();
        if (name.endsWith('.jpeg') || name.endsWith('.jpg')) {
            return 'image/jpeg';
        }
        if (name.endsWith('.png')) {
            return 'image/png';
        }
        return file.type || '';
    }

    function scheduleCompression(delay) {
        if (!state.currentFile) {
            return;
        }
        clearPendingCompression();
        const token = ++state.compressionToken;
        state.compressionTimeout = setTimeout(() => {
            state.compressionTimeout = null;
            runCompression(token);
        }, Math.max(delay, 0));
    }

    async function runCompression(token) {
        setProcessing(true);
        let decodeResult;
        try {
            updateFeedback('正在压缩图片…', 'info');
            const normalizedQuality = normalizeQuality(state.currentQuality);
            decodeResult = await decodeImage(state.currentFile, state.originalUrl);
            if (token !== state.compressionToken) {
                return;
            }

            state.originalDimensions.width = decodeResult.width;
            state.originalDimensions.height = decodeResult.height;
            originalPreview.alt = `原始图片预览，尺寸 ${decodeResult.width}×${decodeResult.height}`;

            const targetDimensions = computeTargetDimensions(decodeResult.width, decodeResult.height);
            const outputType = determineOutputType(state.originalType, normalizedQuality);
            const blob = await renderToBlob(decodeResult.image, targetDimensions, outputType, normalizedQuality);
            if (token !== state.compressionToken) {
                return;
            }

            const scaled = targetDimensions.width !== decodeResult.width || targetDimensions.height !== decodeResult.height;
            handleCompressionSuccess(blob, outputType, targetDimensions);
            if (scaled) {
                updateFeedback(`压缩完成，已自动将图片调整为 ${targetDimensions.width}×${targetDimensions.height} 像素。`, 'success');
            } else {
                updateFeedback('压缩完成，可以下载压缩后的图片。', 'success');
            }
        } catch (error) {
            if (token === state.compressionToken) {
                resetCompressedResult();
                updateFeedback(error?.message || '压缩失败，请稍后重试。', 'error');
            }
        } finally {
            if (decodeResult && typeof decodeResult.close === 'function') {
                decodeResult.close();
            }
            if (token === state.compressionToken) {
                setProcessing(false);
            }
        }
    }

    function decodeImage(file, previewUrl) {
        if (window.createImageBitmap) {
            return createImageBitmap(file).then((bitmap) => ({
                image: bitmap,
                width: bitmap.width,
                height: bitmap.height,
                close: () => {
                    if (typeof bitmap.close === 'function') {
                        bitmap.close();
                    }
                }
            })).catch(() => loadImageElement(previewUrl || URL.createObjectURL(file), !previewUrl));
        }
        return loadImageElement(previewUrl || URL.createObjectURL(file), !previewUrl);
    }

    function loadImageElement(url, shouldRevoke) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
                resolve({
                    image: img,
                    width: img.naturalWidth || img.width,
                    height: img.naturalHeight || img.height,
                    close: () => {
                        img.onload = null;
                        img.onerror = null;
                        img.src = '';
                        if (shouldRevoke) {
                            revokeUrl(url);
                        }
                    }
                });
            };
            img.onerror = () => {
                img.onload = null;
                img.onerror = null;
                img.src = '';
                if (shouldRevoke) {
                    revokeUrl(url);
                }
                reject(new Error('无法解析图片文件，文件可能已损坏。'));
            };
            img.src = url;
        });
    }

    function computeTargetDimensions(width, height) {
        if (!width || !height) {
            return { width: 1, height: 1 };
        }
        let scale = 1;
        const longestSide = Math.max(width, height);
        if (longestSide > MAX_DIMENSION) {
            scale = Math.min(scale, MAX_DIMENSION / longestSide);
        }
        const totalPixels = width * height;
        if (totalPixels * scale * scale > MAX_PIXELS) {
            scale = Math.min(scale, Math.sqrt(MAX_PIXELS / totalPixels));
        }
        scale = Math.min(scale, 1);
        return {
            width: Math.max(1, Math.round(width * scale)),
            height: Math.max(1, Math.round(height * scale))
        };
    }

    function determineOutputType(originalType, quality) {
        if (originalType === 'image/png' && quality < 0.9) {
            return 'image/jpeg';
        }
        if (SUPPORTED_MIME.has(originalType)) {
            return originalType;
        }
        return 'image/jpeg';
    }

    async function renderToBlob(image, dimensions, mimeType, quality) {
        const canvas = document.createElement('canvas');
        canvas.width = dimensions.width;
        canvas.height = dimensions.height;

        const context = canvas.getContext('2d');
        if (!context) {
            canvas.width = canvas.height = 0;
            throw new Error('当前浏览器暂不支持 Canvas 压缩。');
        }

        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
        context.clearRect(0, 0, dimensions.width, dimensions.height);
        context.drawImage(image, 0, 0, dimensions.width, dimensions.height);

        try {
            const blob = await canvasToBlob(canvas, mimeType, mimeType === 'image/png' ? undefined : quality);
            if (!blob) {
                throw new Error('生成压缩图片失败，请尝试调整压缩参数。');
            }
            return blob;
        } finally {
            context.clearRect(0, 0, dimensions.width, dimensions.height);
            canvas.width = 0;
            canvas.height = 0;
        }
    }

    function canvasToBlob(canvas, mimeType, quality) {
        return new Promise((resolve, reject) => {
            if (typeof canvas.toBlob === 'function') {
                canvas.toBlob((blob) => {
                    if (!blob) {
                        reject(new Error('生成压缩图片失败，请稍后重试。'));
                        return;
                    }
                    resolve(blob);
                }, mimeType, quality);
                return;
            }

            try {
                const dataUrl = canvas.toDataURL(mimeType, quality);
                resolve(dataUrlToBlob(dataUrl));
            } catch (error) {
                reject(error);
            }
        });
    }

    function dataUrlToBlob(dataUrl) {
        const parts = dataUrl.split(',');
        const header = parts[0];
        const data = parts[1];
        const mimeMatch = header.match(/data:(.*?);/);
        const mime = mimeMatch ? mimeMatch[1] : 'image/png';
        const binary = atob(data);
        const length = binary.length;
        const buffer = new Uint8Array(length);
        for (let i = 0; i < length; i += 1) {
            buffer[i] = binary.charCodeAt(i);
        }
        return new Blob([buffer], { type: mime });
    }

    function handleCompressionSuccess(blob, outputType, dimensions) {
        if (!(blob instanceof Blob)) {
            throw new Error('生成压缩图片失败，请稍后重试。');
        }

        if (state.compressedUrl) {
            revokeUrl(state.compressedUrl);
        }

        state.outputType = outputType;
        state.compressedBlobSize = blob.size;
        state.compressedUrl = URL.createObjectURL(blob);

        compressedPreview.src = state.compressedUrl;
        compressedPreview.alt = `压缩后预览，尺寸 ${dimensions.width}×${dimensions.height}`;

        const originalSizeValue = state.currentFile ? state.currentFile.size : 0;
        let differenceText = '';
        if (originalSizeValue > 0) {
            const delta = blob.size - originalSizeValue;
            const percentage = ((Math.abs(delta) / originalSizeValue) * 100).toFixed(1);
            if (delta < 0) {
                differenceText = ` (减小了 ${percentage}%)`;
            } else if (delta > 0) {
                differenceText = ` (增大了 ${percentage}%)`;
            }
        }
        compressedSize.textContent = `${formatFileSize(blob.size)}${differenceText}`;

        updateDownloadButton();
    }

    function generateDownloadFileName(file, mimeType) {
        const originalName = (file?.name || '').trim();
        const baseName = originalName ? originalName.replace(/\.[^/.]+$/, '') : 'image';
        const extension = MIME_EXTENSION_MAP[mimeType] || '.jpg';
        return `${baseName || 'image'}_compressed${extension}`;
    }

    function extractFiles(dataTransfer) {
        if (!dataTransfer) {
            return [];
        }
        if (dataTransfer.items) {
            return Array.from(dataTransfer.items)
                .filter((item) => item.kind === 'file')
                .map((item) => item.getAsFile())
                .filter(Boolean);
        }
        return Array.from(dataTransfer.files || []);
    }

    function clearPendingCompression() {
        if (state.compressionTimeout) {
            clearTimeout(state.compressionTimeout);
            state.compressionTimeout = null;
        }
    }

    function resetCompressedResult() {
        if (state.compressedUrl) {
            revokeUrl(state.compressedUrl);
            state.compressedUrl = null;
        }
        state.compressedBlobSize = 0;
        state.outputType = null;
        compressedPreview.removeAttribute('src');
        compressedPreview.alt = '压缩后预览';
        compressedSize.textContent = '0 KB';
        updateDownloadButton();
    }

    function toggleWorkspace(visible) {
        const display = visible ? 'block' : 'none';
        settingsPanel.style.display = display;
        previewContainer.style.display = visible ? 'grid' : 'none';
        downloadArea.style.display = display;
    }

    function updateQualityDisplay(value) {
        state.currentQuality = clampQuality(value);
        qualitySlider.value = state.currentQuality;
        qualityValue.textContent = `${state.currentQuality}%`;
    }

    function normalizeQuality(quality) {
        const normalized = quality / 100;
        if (!Number.isFinite(normalized) || normalized <= 0) {
            return 0.01;
        }
        return Math.min(normalized, 1);
    }

    function clampQuality(value) {
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) {
            return DEFAULT_QUALITY;
        }
        return Math.min(Math.max(Math.round(numeric), MIN_QUALITY), MAX_QUALITY);
    }

    function formatFileSize(bytes) {
        if (!Number.isFinite(bytes) || bytes <= 0) {
            return '0 Bytes';
        }
        const units = ['Bytes', 'KB', 'MB', 'GB'];
        const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
        const value = bytes / Math.pow(1024, exponent);
        return `${value.toFixed(exponent === 0 ? 0 : 2)} ${units[exponent]}`;
    }

    function updateDownloadButton() {
        if (state.processing) {
            downloadBtn.disabled = true;
            downloadBtn.textContent = '正在压缩...';
            return;
        }
        if (!state.compressedUrl) {
            downloadBtn.disabled = true;
            downloadBtn.textContent = '下载压缩后的图片';
            return;
        }
        downloadBtn.disabled = false;
        const sizeInfo = state.compressedBlobSize ? ` (${formatFileSize(state.compressedBlobSize)})` : '';
        downloadBtn.textContent = `下载压缩后的图片${sizeInfo}`;
    }

    function setProcessing(isProcessing) {
        state.processing = isProcessing;
        dropZone.classList.toggle('is-disabled', isProcessing);
        updateDownloadButton();
    }

    function updateFeedback(message, type = 'info') {
        if (!feedback) {
            return;
        }
        if (!message) {
            feedback.textContent = '';
            feedback.className = 'feedback';
            return;
        }
        const validTypes = new Set(['info', 'success', 'error', 'warning']);
        const feedbackType = validTypes.has(type) ? type : 'info';
        feedback.textContent = message;
        feedback.className = `feedback is-visible feedback--${feedbackType}`;
    }

    function cleanupResources() {
        clearPendingCompression();
        if (state.originalUrl) {
            revokeUrl(state.originalUrl);
            state.originalUrl = null;
        }
        if (state.compressedUrl) {
            revokeUrl(state.compressedUrl);
            state.compressedUrl = null;
        }
    }

    function revokeUrl(url) {
        if (url) {
            URL.revokeObjectURL(url);
        }
    }
});
