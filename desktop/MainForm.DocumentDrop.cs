namespace Moji;

internal sealed partial class MainForm
{
    void AttachDocumentDrop(Control control)
    {
        // WebView2 owns separate Chromium windows, including the rendered large-file preview.
        if (control is EditorBrowser editor)
        {
            editor.FilesDropped += OpenDroppedDocument;
            return;
        }

        control.AllowDrop = true;
        control.DragEnter += DocumentDragEnter;
        // RichEdit otherwise changes Copy back to Move as the pointer moves over the text.
        if (control is RichTextBox) control.DragOver += DocumentDragEnter;
        control.DragDrop += (_, e) =>
        {
            if (e.Data?.GetData(DataFormats.FileDrop) is string[] paths)
                OpenDroppedDocument(paths);
            // The host opens the document. RichEdit must not embed it in the old buffer.
            if (control is RichTextBox) e.Effect = DragDropEffects.None;
        };
        control.ControlAdded += (_, e) =>
        {
            if (e.Control != null) AttachDocumentDrop(e.Control);
        };
        foreach (Control child in control.Controls) AttachDocumentDrop(child);
    }

    static void DocumentDragEnter(object? sender, DragEventArgs e)
    {
        bool supported = e.Data?.GetData(DataFormats.FileDrop) is string[] paths && paths.Any(p => IsDocument(p) || EditorBrowser.IsImage(p));
        e.Effect = supported ? e.AllowedEffect & DragDropEffects.Copy : DragDropEffects.None;
    }

    void OpenDroppedDocument(IEnumerable<string> paths)
    {
        if (closing || IsDisposed) return;
        var path = paths.FirstOrDefault(p => Path.IsPathFullyQualified(p) && IsDocument(p) && File.Exists(p));
        if (path != null)
            BeginInvoke(() => Enqueue(() => OpenChecked(path, false)));
        else if (preferences == null) {
            var pictures = paths.Where(p => Path.IsPathFullyQualified(p) && EditorBrowser.IsImage(p) && File.Exists(p)).ToArray();
            if (pictures.Length > 0) BeginInvoke(() => Enqueue(() => InsertLocalImages(pictures)));
        }
    }
}
