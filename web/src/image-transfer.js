// A detached template keeps clipboard HTML inert. Only a single copied image
// (optionally wrapped in a link) should trigger image insertion.
function imageSource(transfer, fromAddress) {
  const html = transfer.getData('text/html');
  if (html && html.length < 512 * 1024) {
    const fragment = document.createElement('template');
    fragment.innerHTML = html;
    const images = fragment.content.querySelectorAll('img');
    if (images.length === 1 && !fragment.content.textContent.trim()) {
      const src = images[0].getAttribute('src');
      if (src && /^https?:\/\//i.test(src)) return src;
    }
  }
  if (fromAddress) {
    const uri = transfer.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#'));
    try {
      const url = new URL(uri);
      if (/^https?:$/.test(url.protocol) && /\.(?:png|apng|jpe?g|jfif|gif|webp|svg|bmp|avif|ico)$/i.test(url.pathname)) return url.href;
    } catch { /* Dragged text or files may have no URI. */ }
  }
  return null;
}

export function pastedImageUrl(transfer) {
  return transfer ? imageSource(transfer, false) : null;
}

export function handleImageAndFileDrops(bridge) {
  if (!bridge) return;
  for (const name of ['dragenter', 'dragover', 'drop']) {
    window.addEventListener(name, event => {
      const transfer = event.dataTransfer;
      if (!transfer) return;
      const files = transfer.types.includes('Files');
      if (!files && !transfer.types.includes('text/uri-list') && !transfer.types.includes('text/html')) return;
      if (name === 'drop') {
        const remote = imageSource(transfer, true);
        if (remote) bridge.postMessage({ type: 'pasteImageUrl', url: remote });
        else if (files) bridge.postMessageWithAdditionalObjects({ type: 'documentDrop' }, transfer.files);
        else return;
      } else transfer.dropEffect = 'copy';
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
}
