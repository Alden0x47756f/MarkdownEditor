using System.Text.RegularExpressions;
using Markdig.Parsers;
using Markdig.Syntax;

namespace Moji;

// Match the editor's empty child items in native source editing and outline indexing.
internal sealed partial class EmptyChildMarker : BlockParser
{
    public EmptyChildMarker() => OpeningCharacters = "-+*0123456789".ToCharArray();

    [GeneratedRegex(@"\A(?:[-+*]|[0-9]{1,9}[.)])\z")]
    private static partial Regex Marker();

    public override BlockState TryOpen(BlockProcessor processor)
    {
        if (processor.IsCodeIndent || processor.CurrentBlock is not ParagraphBlock { Parent: ListItemBlock { IsOpen: true } item })
            return BlockState.None;
        var marker = processor.Line.AsSpan().TrimEnd(" \t");
        if (!Marker().IsMatch(marker)) return BlockState.None;

        // Keep using the parent's native list parser for all subsequent lines.
        var parser = item.Parser!;
        bool ordered = char.IsAsciiDigit(marker[0]);
        string? ordinal = ordered ? marker[..^1].ToString() : null;
        var span = new SourceSpan(processor.Start, processor.Line.End);
        var child = new ListItemBlock(parser)
        {
            Span = span, Column = processor.Column, ColumnWidth = -(marker.Length + 1),
            Order = ordered ? int.Parse(ordinal!) : 0, NewLine = processor.Line.NewLine
        };
        var list = new ListBlock(parser)
        {
            Span = span, Column = processor.Column, IsOrdered = ordered,
            BulletType = ordered ? '1' : marker[0], OrderedStart = ordinal,
            OrderedDelimiter = ordered ? marker[^1] : '\0', DefaultOrderedStart = ordered ? "1" : null
        };
        processor.NewBlocks.Push(child);
        processor.NewBlocks.Push(list);
        return BlockState.ContinueDiscard;
    }
}
