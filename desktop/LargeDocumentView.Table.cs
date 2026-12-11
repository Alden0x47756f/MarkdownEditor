using System.Text.Json;

namespace Moji;

internal sealed partial class LargeDocumentView
{
    private void EditPageTable(JsonElement message)
    {
        if (!previewReady || !message.TryGetProperty("taskPage", out var id) ||
            !id.TryGetInt32(out int generation) || generation != taskPage ||
            !message.TryGetProperty("start", out var position) || !position.TryGetInt32(out int start) ||
            !message.TryGetProperty("before", out var oldText) || oldText.ValueKind != JsonValueKind.String ||
            !message.TryGetProperty("after", out var newText) || newText.ValueKind != JsonValueKind.String) return;

        string before = oldText.GetString()!, after = newText.GetString()!;
        // A table touching a clipped window edge may continue on another page.
        if (before.Length == 0 || start < 0 || start > page.Raw.Length - before.Length ||
            start == 0 && page.Start != 0 || start + before.Length == page.Raw.Length && page.End < size ||
            !page.Raw.AsSpan(start, before.Length).SequenceEqual(before))
        {
            LoadPreview();
            return;
        }
        if (before == after) return;
        int caret = editor.SelectionStart;
        var change = page.ReplaceRaw(start, before, after);
        changing = true;
        try
        {
            editor.Text = page.Display;
            editor.Select(Math.Min(caret, editor.TextLength), 0);
        }
        finally { changing = false; }
        RecordChange(change);
        LoadPreview();
    }
}
