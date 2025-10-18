// 图片压缩应用主逻辑
// 提升点：
// - 增强错误处理与文件校验
// - 限制超大分辨率以避免内存占用和崩溃
// - 统一并复用图片解码，避免重复 FileReader 开销
// - 对 Canvas.toBlob 提供兼容性回退
// - 对滑块值做节流与边界约束

document.addEventListener('DOMContentLoaded', function () {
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
    const messageEl = document.getElementById('message');

    // 常量与阈值
    const ALLOWED_TYPES = ['image/jpeg', 'image/png'];
    const MAX_FILE_SIZE = 20 * 1024 * 1024; // 20MB
    const MAX_DIMENSION = 4096; // 画布最大边限制，避免过大内存开销
    const MIN_JPEG_QUALITY = 0.2;
    const MAX_JPEG_QUALITY = 0.95;

    // 当前状态
    let currentFile = null;
    let originalObjectUrl = null;
    let currentCompressedUrl = null;
    let originalImage = null; // 复用已解码图片，避免重复读取
    let opCounter = 0; // 用于避免竞态：仅处理最新的压缩任务
    let debounceTimer = null; // 滑块节流

    // 事件绑定
    dropZone.addEventListener('click', () => fileInput.click());

    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.style.borderColor = '#0071e3';
        dropZone.style.background = '#f5f5f7';
    });

    dropZone.addEventListener('dragleave', (e) => {
        e.preventDefault();
        dropZone.style.borderColor = '#86868b';
        dropZone.style.background = 'white';
    });

    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.style.borderColor = '#86868b';
        dropZone.style.background = 'white';

        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (!file) {
            showMessage('未检测到文件，请重试。', 'warning');
            return;
        }
        if (!validateFile(file)) return;
        processFile(file);
    });

    fileInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        if (!validateFile(file)) return;
        processFile(file);
    });

    qualitySlider.addEventListener('input', () => {
        // 节流，避免频繁重压缩
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            qualityValue.textContent = `${qualitySlider.value}%`;
            compressCurrentQuality();
        }, 150);
    });

    // 文件校验
    function validateFile(file) {
        if (!file) {
            showMessage('请选择图片文件。', 'warning');
            return false;
        }
        if (!ALLOWED_TYPES.includes(file.type)) {
            showMessage('仅支持 JPG 和 PNG 图片。', 'error');
            return false;
        }
        if (file.size === 0) {
            showMessage('文件大小为 0，请选择有效图片。', 'error');
            return false;
        }
        if (file.size > MAX_FILE_SIZE) {
            showMessage(`文件过大（${formatFileSize(file.size)}）。最大支持 ${formatFileSize(MAX_FILE_SIZE)}。`, 'error');
            return false;
        }
        clearMessage();
        return true;
    }

    // 处理文件
    async function processFile(file) {
        clearMessage();

        // 清理旧资源
        if (originalObjectUrl) {
            URL.revokeObjectURL(originalObjectUrl);
            originalObjectUrl = null;
        }
        if (currentCompressedUrl) {
            URL.revokeObjectURL(currentCompressedUrl);
            currentCompressedUrl = null;
        }
        originalImage = null;
        compressedPreview.removeAttribute('src');
        compressedSize.textContent = '0 KB';
        downloadArea.style.display = 'none';

        currentFile = file;
        opCounter++;

        // 原图展示
        originalObjectUrl = URL.createObjectURL(file);
        originalPreview.src = originalObjectUrl;
        originalSize.textContent = formatFileSize(file.size);

        // 显示设置与预览区域
        settingsPanel.style.display = 'block';
        previewContainer.style.display = 'grid';

        try {
            // 解码图片，仅执行一次
            originalImage = await loadImage(originalObjectUrl);

            // 超大分辨率提示（> 30MP 仅提示，不阻塞）
            const megaPixels = (originalImage.width * originalImage.height) / (1024 * 1024);
            if (megaPixels > 30) {
                showMessage(`提示：该图片分辨率较大（约 ${megaPixels.toFixed(1)} MP），压缩可能需要较长时间。`, 'warning');
            }

            compressCurrentQuality();
        } catch (err) {
            showMessage('图片加载失败，请重试或更换文件。', 'error');
        }
    }

    function compressCurrentQuality() {
        if (!originalImage || !currentFile) return;
        const rawQuality = Number(qualitySlider.value) / 100;
        const quality = clamp(rawQuality, MIN_JPEG_QUALITY, MAX_JPEG_QUALITY);
        const opId = ++opCounter; // 标记本次任务
        compressImage(originalImage, currentFile.type, quality, opId);
    }

    // 压缩核心
    async function compressImage(img, originalType, quality, opId) {
        try {
            const { width, height } = computeDrawSize(img, originalType, quality);

            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');

            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, width, height);

            // 保持原始格式，避免意外丢失透明度
            const outputType = originalType; // 'image/jpeg' | 'image/png'
            const blob = await canvasToBlob(canvas, outputType, outputType === 'image/jpeg' ? quality : undefined);

            // 忽略过期任务
            if (opId !== opCounter) return;

            if (!blob) {
                showMessage('压缩失败，请重试。', 'error');
                return;
            }

            if (currentCompressedUrl) URL.revokeObjectURL(currentCompressedUrl);
            currentCompressedUrl = URL.createObjectURL(blob);
            compressedPreview.src = currentCompressedUrl;

            const ratio = currentFile.size ? (1 - blob.size / currentFile.size) : 0;
            const ratioText = ratio >= 0
                ? `减小了 ${(ratio * 100).toFixed(1)}%`
                : `增大了 ${Math.abs(ratio * 100).toFixed(1)}%`;
            compressedSize.textContent = `${formatFileSize(blob.size)} (${ratioText})`;

            downloadBtn.onclick = () => {
                const link = document.createElement('a');
                link.href = currentCompressedUrl;
                const extension = outputType === 'image/jpeg' ? '.jpg' : '.png';
                const baseName = (currentFile.name && currentFile.name.replace(/\.[^/.]+$/, '')) || 'image';
                link.download = `${baseName}_compressed${extension}`;
                link.click();
            };
            downloadArea.style.display = 'block';
        } catch (err) {
            showMessage('压缩过程中出现错误。', 'error');
        }
    }

    // 根据质量与类型计算绘制尺寸
    function computeDrawSize(img, type, quality) {
        let width = img.width;
        let height = img.height;

        // 最大边界限制
        const maxSide = Math.max(width, height);
        const scaleByMax = Math.min(1, MAX_DIMENSION / maxSide);

        if (type === 'image/png') {
            // PNG 的 quality 参数对压缩影响有限，采用分辨率缩放来实现可视化的“质量”控制
            const scaleByQuality = Math.sqrt(quality); // 质量 0.25 -> 尺寸 0.5
            const scale = Math.min(scaleByMax, scaleByQuality);
            width = Math.max(1, Math.floor(width * scale));
            height = Math.max(1, Math.floor(height * scale));
        } else {
            // JPEG 主要通过质量参数压缩，同时应用最大边限制
            width = Math.max(1, Math.floor(width * scaleByMax));
            height = Math.max(1, Math.floor(height * scaleByMax));
        }
        return { width, height };
    }

    // Canvas 转 Blob（带回退）
    function canvasToBlob(canvas, type, quality) {
        return new Promise((resolve) => {
            if (canvas.toBlob) {
                try {
                    canvas.toBlob((blob) => {
                        if (blob) return resolve(blob);
                        // 某些环境下可能返回 null
                        try {
                            const dataURL = canvas.toDataURL(type, quality);
                            resolve(dataURLToBlob(dataURL));
                        } catch (_) {
                            resolve(null);
                        }
                    }, type, quality);
                } catch (_) {
                    // toBlob 抛错时退回到 DataURL
                    try {
                        const dataURL = canvas.toDataURL(type, quality);
                        resolve(dataURLToBlob(dataURL));
                    } catch (err) {
                        resolve(null);
                    }
                }
            } else {
                try {
                    const dataURL = canvas.toDataURL(type, quality);
                    resolve(dataURLToBlob(dataURL));
                } catch (err) {
                    resolve(null);
                }
            }
        });
    }

    function dataURLToBlob(dataURL) {
        const parts = dataURL.split(',');
        if (parts.length < 2) return null;
        const mimeMatch = parts[0].match(/:(.*?);/);
        const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
        const bstr = atob(parts[1]);
        let n = bstr.length;
        const u8arr = new Uint8Array(n);
        while (n--) {
            u8arr[n] = bstr.charCodeAt(n);
        }
        return new Blob([u8arr], { type: mime });
    }

    function loadImage(url) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('Image load error'));
            img.src = url;
        });
    }

    function clamp(n, min, max) {
        return Math.min(Math.max(n, min), max);
    }

    // 格式化文件大小
    function formatFileSize(bytes) {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }

    // 消息通知
    function showMessage(text, type = 'info') {
        if (!messageEl) return;
        messageEl.textContent = text || '';
        messageEl.className = `message message--${type}`;
        messageEl.style.display = text ? 'block' : 'none';
    }

    function clearMessage() {
        showMessage('', 'info');
        messageEl && (messageEl.style.display = 'none');
    }

    // 页面卸载时释放 URL
    window.addEventListener('beforeunload', () => {
        if (originalObjectUrl) URL.revokeObjectURL(originalObjectUrl);
        if (currentCompressedUrl) URL.revokeObjectURL(currentCompressedUrl);
    });
});
