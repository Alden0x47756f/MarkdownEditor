using System.Text;
using System.Text.RegularExpressions;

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
        Display = ToDisplay(raw);
        var index = raw.IndexOfAny(['\r', '\n']);
        newline = index < 0 ? newline
            : raw[index] == '\n' ? "\n"
            : index + 1 < raw.Length && raw[index + 1] == '\n' ? "\r\n" : "\r";
    }

    public static string Normalize(string raw) => raw.Replace("\r\n", "\n").Replace('\r', '\n');

    // RichEdit terminates at NUL and rewrites its reserved characters. Give
    // each one a single UTF-16 display unit and keep the original in Raw.
    public static string ToDisplay(string raw) =>
        Regex.Replace(Normalize(raw), @"[\0\a\u2028\u2029\ufdd0-\ufdef\ufff9-\uffff]", match => match.Value[0] switch
        {
            '\0' => "␀", '\a' => "␇", '\u2028' => "\v", '\u2029' => "\n", _ => "□"
        });

    public string WithDocumentNewlines(string value) => Normalize(value).Replace("\n", newline);

    public string RawRange(int first, int last) => Raw[RawIndex(first)..RawIndex(last)];

    // Formatting existing rows should not change the line terminators between
    // them. Only commands that change the number of rows need the default.
    public string WithOriginalEndings(string original, string value)
    {
        if (!value.Contains('\n')) return value;
        var endings = Regex.Matches(original, @"\r\n|\r|\n");
        if (value.AsSpan().Count('\n') != endings.Count) return WithDocumentNewlines(value);
        int line = 0;
        return Regex.Replace(value, "\n", _ => endings[line++].Value);
    }

    internal int RawIndex(int displayIndex, int fromRaw = 0)
    {
        int index = fromRaw;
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

    public static string SeparateEndings(string value, bool afterCr, bool beforeLf)
    {
        if (afterCr && value.StartsWith('\n')) value = "\r" + value;
        if (beforeLf && value.EndsWith('\r')) value += '\n';
        return value;
    }

    public Change ReplaceRaw(int start, string before, string after)
    {
        // Joining a lone CR and a lone LF would silently merge two display
        // lines and leave an undo boundary inside CRLF. Expand the CR instead.
        int end = start + before.Length;
        bool priorCr = start > 0 && Raw[start - 1] == '\r', nextLf = end < Raw.Length && Raw[end] == '\n';
        if (priorCr && after.Length == 0 && nextLf)
        {
            start--;
            before = "\r" + before;
            after = "\r\n";
        }
        else after = SeparateEndings(after, priorCr, nextLf);
        var change = new Change(RawByteOffset(start), before, after);
        Raw = string.Concat(Raw.AsSpan(0, start), after, Raw.AsSpan(end));
        Display = ToDisplay(Raw);
        return change;
    }

    public Change? Update(string value, int caret)
    {
        value = Normalize(value);
        if (value == Display) return null;
        int prefix = 0, suffix = 0;
        int shortest = Math.Min(value.Length, Display.Length);
        while (prefix < shortest && Display[prefix] == value[prefix]) prefix++;
        // Repeated characters make a text-only diff ambiguous. Prefer the edit
        // that ends at the native caret if it leaves an identical suffix.
        int previousEnd = caret + Display.Length - value.Length;
        int candidate = Math.Min(caret, previousEnd);
        if (candidate >= 0 && candidate < prefix && value.AsSpan(caret).SequenceEqual(Display.AsSpan(previousEnd)))
            prefix = candidate;
        if (prefix > 0 && char.IsHighSurrogate(Display[prefix - 1])) prefix--;
        while (suffix < shortest - prefix && Display[^(suffix + 1)] == value[^(suffix + 1)]) suffix++;
        if (suffix > 0 && char.IsLowSurrogate(Display[^suffix])) suffix--;
        int first = RawIndex(prefix), last = RawIndex(Display.Length - suffix);
        var removed = Raw[first..last];
        var inserted = value[prefix..(value.Length - suffix)].Replace("\n", newline);
        return ReplaceRaw(first, removed, inserted);
    }
}
