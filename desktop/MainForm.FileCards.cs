namespace Moji;

internal sealed partial class MainForm
{
    private sealed record CachedOutline(DateTime? Modified, long Length, string Text);
    private readonly Dictionary<string, CachedOutline> fileOutlineCache = new(StringComparer.OrdinalIgnoreCase);
    private CancellationTokenSource? fileView;
    private string? fileViewDirectory;
    private bool cardsPopulated, previewPumpScheduled;

    private void StopFilePreviews()
    {
        var oldView = fileView;
        fileView = null;
        fileViewDirectory = null;
        cardsPopulated = previewPumpScheduled = false;
        oldView?.Cancel();
        oldView?.Dispose();
    }

    private async void RefreshFileCards()
    {
        string directory = BaseDirectory;
        bool sameDirectory = string.Equals(fileViewDirectory, directory, StringComparison.OrdinalIgnoreCase);
        StopFilePreviews();
        if (!sameDirectory || directory.Length == 0) listing.Items.Clear();
        if (directory.Length == 0) return;

        var view = fileView = new CancellationTokenSource();
        var token = view.Token;
        fileViewDirectory = directory;
        try
        {
            var rows = await Task.Run(() => EnumerateFileCards(directory, token), token);
            if (fileView != view) return;
            int top = sameDirectory ? listing.TopIndex : 0;
            listing.BeginUpdate();
            try
            {
                listing.Items.Clear();
                int active = -1;
                foreach (var row in rows)
                {
                    string path = row.FilePath!;
                    if (fileOutlineCache.TryGetValue(path, out var cached)
                        && cached.Modified == row.Modified && cached.Length == row.ByteLength)
                    {
                        row.Summary = cached.Text;
                        row.PreviewReady = true;
                    }
                    int index = listing.Items.Add(row);
                    if (string.Equals(path, currentPath, StringComparison.OrdinalIgnoreCase)) active = index;
                }
                if (active >= 0) listing.SelectedIndex = active;
                if (sameDirectory && listing.Items.Count > 0)
                    listing.TopIndex = Math.Clamp(top, 0, listing.Items.Count - 1);
                cardsPopulated = true;
            }
            finally { listing.EndUpdate(); }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            if (fileView != view) return;
            listing.Items.Clear();
            details.Text = "无法读取所在目录：" + ex.Message;
        }
    }

    private static List<NavItem> EnumerateFileCards(string directory, CancellationToken token)
    {
        var rows = new List<NavItem>();
        foreach (var file in new DirectoryInfo(directory).EnumerateFiles())
        {
            token.ThrowIfCancellationRequested();
            if (!IsDocument(file.Name)) continue;
            try
            {
                rows.Add(new NavItem(file.Name, 1, 0, file.FullName)
                {
                    Modified = file.LastWriteTime, ByteLength = file.Length
                });
            }
            catch (FileNotFoundException) { } // The file was removed during enumeration.
        }
        rows.Sort((a, b) => StringComparer.CurrentCultureIgnoreCase.Compare(a.Text, b.Text));
        return rows;
    }

    private void RequestFilePreview(int index)
    {
        if (fileView is not { } view || !cardsPopulated || previewPumpScheduled
            || listing.Items[index] is not NavItem { PreviewReady: false }) return;
        previewPumpScheduled = true;
        BeginInvoke(() => ReadVisiblePreviews(view));
    }

    // Re-evaluate visibility after every read: fast scrolling should not queue the whole directory.
    private async void ReadVisiblePreviews(CancellationTokenSource view)
    {
        if (view != fileView) return;
        var token = view.Token;
        try
        {
            while (view == fileView)
            {
                int first = Math.Max(0, listing.TopIndex);
                int limit = Math.Min(listing.Items.Count, first + listing.ClientSize.Height / Math.Max(1, listing.ItemHeight) + 2);
                int index = first;
                while (index < limit && ((NavItem)listing.Items[index]).PreviewReady) index++;
                if (index == limit) return;
                var row = (NavItem)listing.Items[index];
                string path = row.FilePath!;
                string text = await Task.Run(() => SidebarOutlinePreview.Read(path, token), token);
                if (view != fileView) return;
                row.Summary = text;
                row.PreviewReady = true;
                if (fileOutlineCache.Count >= 256 && !fileOutlineCache.ContainsKey(path))
                    fileOutlineCache.Remove(fileOutlineCache.Keys.First());
                fileOutlineCache[path] = new(row.Modified, row.ByteLength, text);
                listing.Invalidate(listing.GetItemRectangle(index));
            }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        finally { if (view == fileView) previewPumpScheduled = false; }
    }
}
