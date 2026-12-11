using System.Text;

namespace Moji;

/// <summary>Maps the editor's LF/UTF-16 positions to the original UTF-8 bytes.</summary>
internal sealed class TextWindow
{
    public string Raw { get; private set; } = "";
    public string Display { get; private set; } = "";
    public long Start { get; private set; }
    public long End { get; private set; }
    private string newline = Environment.NewLine;
    public void SetDefaultNewline(string value) => newline = value;

    public void Reset(long start, long end, string raw)
    {
        Start = start;
        End = end;
        Raw = raw;
        Display = Normalize(raw);
        var index = raw.IndexOfAny(['\r', '\n']);
        newline = index < 0 ? newline
            : raw[index] == '\n' ? "\n"
            : index + 1 < raw.Length && raw[index + 1] == '\n' ? "\r\n" : "\r";
    }

    public static string Normalize(string raw) => raw.Replace("\r\n", "\n").Replace('\r', '\n');
    public string WithDocumentNewlines(string value) => Normalize(value).Replace("\n", newline);

    internal int RawIndex(int displayIndex)
    {
        int index = 0;
        for (int position = 0; position < displayIndex; position++, index++)
            if (Raw[index] == '\r' && index + 1 < Raw.Length && Raw[index + 1] == '\n') index++;
        return index;
    }

    public long ByteOffset(int displayIndex) => RawByteOffset(RawIndex(Math.Clamp(displayIndex, 0, Display.Length)));

    public long RawByteOffset(int rawIndex)
    {
        int index = Math.Clamp(rawIndex, 0, Raw.Length);
        if (index < Raw.Length && char.IsLowSurrogate(Raw[index])) index--;
        return Start + Encoding.UTF8.GetByteCount(Raw.AsSpan(0, index));
    }

    // Navigation offsets always come from UTF-8/CRLF-aligned engine reads or
    // native text positions. Positions outside the window map to its edges.
    public int RawIndexAt(long byteOffset)
    {
        if (byteOffset <= Start) return 0;
        byte[] bytes = Encoding.UTF8.GetBytes(Raw);
        if (byteOffset - Start >= bytes.Length) return Raw.Length;
        int count = (int)(byteOffset - Start);
        while (count > 0 && (bytes[count] & 0xc0) == 0x80) count--;
        return Encoding.UTF8.GetCharCount(bytes.AsSpan(0, count));
    }

    public int DisplayIndex(long byteOffset)
    {
        int index = RawIndexAt(byteOffset);
        return index - Raw.AsSpan(0, index).Count("\r\n");
    }

    public sealed record Change(long Offset, string Before, string After, long ArchiveOffset = -1, long ArchivedBytes = 0, string? Suffix = null);

    public Change ReplaceRaw(int start, string before, string after)
    {
        var change = new Change(RawByteOffset(start), before, after);
        Raw = string.Concat(Raw.AsSpan(0, start), after, Raw.AsSpan(start + before.Length));
        Display = Normalize(Raw);
        return change;
    }

    public Change? Update(string value)
    {
        value = Normalize(value);
        if (value == Display) return null;
        int prefix = 0, suffix = 0;
        int shortest = Math.Min(value.Length, Display.Length);
        while (prefix < shortest && Display[prefix] == value[prefix]) prefix++;
        if (prefix > 0 && char.IsHighSurrogate(Display[prefix - 1])) prefix--;
        while (suffix < shortest - prefix && Display[^(suffix + 1)] == value[^(suffix + 1)]) suffix++;
        if (suffix > 0 && char.IsLowSurrogate(Display[^suffix])) suffix--;
        int first = RawIndex(prefix), last = RawIndex(Display.Length - suffix);
        var removed = Raw[first..last];
        var inserted = value[prefix..(value.Length - suffix)].Replace("\n", newline);
        var delta = new Change(Start + Encoding.UTF8.GetByteCount(Raw.AsSpan(0, first)), removed, inserted);
        Raw = string.Concat(Raw.AsSpan(0, first), inserted, Raw.AsSpan(last));
        Display = value;
        return delta;
    }
}
