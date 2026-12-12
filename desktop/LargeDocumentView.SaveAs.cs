using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace Moji;

internal sealed partial class LargeDocumentView
{
    // The engine, history, selection and viewport all use UTF-8 byte offsets.
    // Markdig's offsets into the complete source are UTF-16 instead.
    internal sealed record ImageEdit(long Start, string Before, string After)
    {
        public long End => Start + Encoding.UTF8.GetByteCount(Before);
        public int Delta => Encoding.UTF8.GetByteCount(After) - Encoding.UTF8.GetByteCount(Before);
    }

    internal sealed record ImageMove(List<ImageEdit> Edits, TextWindow.Change[] Undo, TextWindow.Change[] Redo)
    {
        public long Map(long position)
        {
            foreach (var edit in Edits)
                if (position > edit.Start) position = Math.Max(edit.Start, position + edit.Delta);
            return position;
        }
    }

    internal sealed class ImageMoveUnavailable(string reason) : Exception(reason);

    private static bool MayHaveImage(string text) =>
        text.Contains("![", StringComparison.Ordinal) || text.Contains("<img", StringComparison.OrdinalIgnoreCase);

    private static List<ImageEdit> ImageEdits(string text, string from, string to)
    {
        var edits = new List<ImageEdit>();
        if (!MayHaveImage(text)) return edits;
        int end = text.Length;
        long offset = Encoding.UTF8.GetByteCount(text);
        foreach (var change in ImageReferences.FindChanges(text, from, to))
        {
            offset -= Encoding.UTF8.GetByteCount(text.AsSpan(change.Start, end - change.Start));
            end = change.Start;
            string before = text[change.Start..change.End];
            if (before != change.Insert) edits.Add(new(offset, before, change.Insert));
        }
        return edits;
    }

    internal ImageMove? PrepareImageMove(string from, string to)
    {
        // Scan bytes in the engine before sending any large text over JSON.
        bool Marked(object? archive = null) => engine.Call(archive == null
            ? new { op = "imageMarkers" }
            : new { op = "imageMarkers", archive, includeDefinitions = true }).GetProperty("found").GetBoolean();
        var check = new ImageReferences.SegmentCheck(from, to);
        foreach (var change in undo.Concat(redo))
        {
            if (change.ArchiveOffset < 0 || change.ArchivedBytes <= 0) continue;
            var archive = new { offset = change.ArchiveOffset, length = change.ArchivedBytes };
            if (!Marked(archive)) continue;
            if (LargeDocumentOutput.Segments(engine, archive.length, inspectImages: true, archive: archive)
                .Any(p => check.HasRelativeImage(p.Text)))
                throw new ImageMoveUnavailable("跨页编辑的撤销记录中包含相对路径图片，无法安全改写已归档的内容。");
        }
        // References in deleted text may use definitions still in the document.
        bool NeedSource() => size > 0 && (check.HasUnresolvedReferences || Marked());
        if (size > MainForm.LargeThreshold)
        {
            if (undo.Any(c => check.HasRelativeImage(c.Before)) || redo.Any(c => check.HasRelativeImage(c.After)) ||
                NeedSource() && LargeDocumentOutput.Segments(engine, size, inspectImages: true).Any(p => check.HasRelativeImage(p.Text)))
                throw new ImageMoveUnavailable("文档超过 8 MiB，分段读取时无法安全重写正文或撤销记录中的图片引用。");
            return null;
        }
        bool historyMarkers = undo.Any(c => MayHaveImage(c.Before)) || redo.Any(c => MayHaveImage(c.After));
        if (!historyMarkers && !NeedSource()) return null;
        string source = string.Concat(RangeChunks(0, size));
        var edits = ImageEdits(source, from, to);
        if ((check.HasUnresolvedReferences || check.HasLocalDefinitions) && check.HasRelativeImage(source, referencesOnly: true))
            throw new ImageMoveUnavailable("跨页编辑的撤销记录与正文存在相互引用的相对路径图片，无法安全改写已归档的内容。");
        if (edits.Count == 0 && !historyMarkers)
            return null;
        var past = Project(undo, true);
        var future = Project(redo, false);
        if (past.Sum(Cost) + future.Sum(Cost) > 8 * 1024 * 1024)
            throw new ImageMoveUnavailable("改写图片路径后，撤销记录会超过低内存模式的容量。");
        return new(edits, past, future);

        // Carry each automatic path adjustment back through the user's edits.
        // They must still undo in a single step, without undoing Save As first.
        TextWindow.Change[] Project(LinkedList<TextWindow.Change> stack, bool backwards)
        {
            var result = stack.ToArray();
            var paths = edits.ToList();
            int lastRestore = Array.FindIndex(result, c => MayHaveImage(backwards ? c.Before : c.After));
            List<byte>? raw = lastRestore < 0 ? null : new(Encoding.UTF8.GetBytes(source));
            for (int i = result.Length - 1; i >= 0; i--)
            {
                var change = result[i];
                string current = backwards ? change.After : change.Before;
                string restored = backwards ? change.Before : change.After;
                long before = change.ArchiveOffset < 0 ? Encoding.UTF8.GetByteCount(change.Before) : change.ArchivedBytes;
                long after = Encoding.UTF8.GetByteCount(change.After) + (change.Suffix == null ? 0 :
                    change.ArchivedBytes + Encoding.UTF8.GetByteCount(change.Suffix));
                long length = backwards ? after : before, delta = backwards ? before - after : after - before;
                long moved = change.Offset;
                for (int j = 0; j < paths.Count; j++)
                {
                    var path = paths[j];
                    if (path.End <= change.Offset) moved += path.Delta;
                    else if (path.Start >= change.Offset + length) paths[j] = path with { Start = path.Start + delta };
                    else if (change.ArchiveOffset < 0 && path.Start >= change.Offset && path.End <= change.Offset + length)
                    {
                        current = ReplaceUrl(current, path, change.Offset);
                        paths.RemoveAt(j--);
                    }
                    else throw new ImageMoveUnavailable("图片路径与历史编辑范围交叠，自动重写可能破坏撤销记录。");
                }
                if (raw != null && i >= lastRestore)
                {
                    if (change.ArchiveOffset >= 0 || raw.Count + delta > MainForm.LargeThreshold)
                        throw new ImageMoveUnavailable("图片涉及已归档的大段编辑，无法安全转换撤销记录。");
                    raw.RemoveRange((int)change.Offset, (int)length);
                    raw.InsertRange((int)change.Offset, Encoding.UTF8.GetBytes(restored));
                    if (MayHaveImage(restored))
                    {
                        // Parse in context so a deleted code example stays literal.
                        var earlier = ImageEdits(Encoding.UTF8.GetString(CollectionsMarshal.AsSpan(raw)), from, to);
                        int kept = 0;
                        foreach (var path in earlier)
                            if (path.Start >= change.Offset && path.End <= change.Offset + length + delta)
                                restored = ReplaceUrl(restored, path, change.Offset);
                            else if (kept >= paths.Count || paths[kept++] != path)
                                throw new ImageMoveUnavailable("撤销图片编辑时还会更改其他位置的引用。");
                        if (kept != paths.Count)
                            throw new ImageMoveUnavailable("撤销图片编辑时还会更改其他位置的引用。");
                        paths = earlier;
                    }
                }
                result[i] = change with { Offset = moved, Before = backwards ? restored : current,
                    After = backwards ? current : restored };
            }
            return result;
        }
    }

    private static string ReplaceUrl(string value, ImageEdit path, long start)
    {
        int at = Encoding.UTF8.GetCharCount(Encoding.UTF8.GetBytes(value).AsSpan(0, (int)(path.Start - start)));
        return value[..at] + path.After + value[(at + path.Before.Length)..];
    }

    internal JsonElement SaveMoved(ImageMove move, Func<JsonElement> save)
    {
        int applied = 0;
        try
        {
            foreach (var edit in move.Edits)
            {
                engine.Call(new { op = "edit", start = edit.Start, end = edit.End, text = edit.After });
                applied++;
            }
            return save();
        }
        catch
        {
            while (applied > 0)
            {
                var edit = move.Edits[--applied];
                engine.Call(new { op = "edit", start = edit.Start, end = edit.End + edit.Delta, text = edit.Before });
            }
            throw;
        }
    }

    internal void ApplyImageMove(ImageMove move)
    {
        undo.Clear(); redo.Clear();
        foreach (var change in move.Undo) undo.AddLast(change);
        foreach (var change in move.Redo) redo.AddLast(change);
        historyBytes = undo.Sum(Cost) + redo.Sum(Cost);
        if (move.Edits.Count == 0) return;
        var selection = SelectionBytes();
        long anchor = move.Map(viewOffset);
        size = move.Map(size);
        keyboardAnchor = null;
        ShowBuffer(WindowAround(anchor), move.Map(selection.Start), move.Map(selection.End), anchor, previewPixelY);
        BeginIndex();
    }
}
