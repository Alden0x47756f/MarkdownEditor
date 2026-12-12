using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using Markdig;
using Markdig.Syntax;
using Markdig.Syntax.Inlines;

namespace Moji;

// Adjust only source spans corresponding to actual image destinations. This
// preserves reference labels, titles, metadata, code examples and line endings.
internal static partial class ImageReferences
{
    static readonly MarkdownPipeline Pipeline=new MarkdownPipelineBuilder()
        .UseYamlFrontMatter().UsePipeTables().UseMathematics().UsePreciseSourceLocation().Build();

    [GeneratedRegex("""<!--.*?-->|<(?:pre|code|script|style)\b[^>]*>.*?</(?:pre|code|script|style)\s*>|<img\b(?<attrs>(?:[^>"']|"[^"]*"|'[^']*')*)>""",RegexOptions.IgnoreCase|RegexOptions.Singleline)]
    private static partial Regex HtmlImages();
    [GeneratedRegex("""(?:^|\s)(?<name>[^\s"'=<>/`]+)\s*=\s*(?:"(?<val>[^"]*)"|'(?<val>[^']*)'|(?<val>[^\s"'=<>`]+))""",RegexOptions.IgnoreCase)]
    private static partial Regex HtmlAttributes();

    public readonly record struct PathChange(int Start,int End,string Insert);

    public static string ForSaveAs(string text,string previousDirectory,string nextDirectory,out PathChange[] changes)
    {
        changes=[];
        if(string.IsNullOrEmpty(previousDirectory) || string.Equals(previousDirectory,nextDirectory,StringComparison.OrdinalIgnoreCase))return text;
        var edits=new Dictionary<(int Start,int Length),string>();
        var doc=Markdown.Parse(text,Pipeline);
        foreach(var node in doc.Descendants()) {
            if(node is LinkInline {IsImage:true,Url:{Length:>0} url} link) {
                var span=link.UrlSpan;
                if(span.Length==0 || span.Start<0 || span.End>=text.Length)continue;
                string? relocated=RelativeUrl(url,previousDirectory,nextDirectory);
                if(relocated!=null) edits[(span.Start,span.Length)]=text[span.Start]=='<'?"<"+relocated+">":relocated;
            } else if(node is HtmlInline or HtmlBlock) {
                var span=node.Span;
                string html=text.Substring(span.Start,span.Length);
                foreach(Match tag in HtmlImages().Matches(html)){
                    Group attrs=tag.Groups["attrs"];
                    if(!attrs.Success)continue;
                    foreach(Match attr in HtmlAttributes().Matches(attrs.Value)){
                        if(!attr.Groups["name"].Value.Equals("src",StringComparison.OrdinalIgnoreCase))continue;
                        Group value=attr.Groups["val"];
                        string? relocated=RelativeUrl(WebUtility.HtmlDecode(value.Value),previousDirectory,nextDirectory);
                        if(relocated!=null)edits[(span.Start+attrs.Index+value.Index,value.Length)]=WebUtility.HtmlEncode(relocated);
                        break;
                    }
                }
            }
        }
        if(edits.Count==0)return text;
        changes=edits.OrderByDescending(x=>x.Key.Start)
            .Select(x=>new PathChange(x.Key.Start,x.Key.Start+x.Key.Length,x.Value)).ToArray();
        var output=new StringBuilder(text);
        foreach(var edit in changes){
            output.Remove(edit.Start,edit.End-edit.Start);output.Insert(edit.Start,edit.Insert);
        }
        return output.ToString();
    }
    static string? RelativeUrl(string url,string from,string to)
    {
        if(url.StartsWith('#') || url.StartsWith("//",StringComparison.Ordinal) ||
           Path.IsPathRooted(url) || Uri.TryCreate(url,UriKind.Absolute,out _))return null;
        int split=url.IndexOfAny(['?','#']);
        string path=split<0?url:url[..split];
        if(path.Length==0)return null;
        string full=Path.GetFullPath(Uri.UnescapeDataString(path),from);
        string relative=Path.GetRelativePath(to,full);
        string result=Path.IsPathFullyQualified(relative)?new Uri(full).AbsoluteUri:
            string.Join("/",relative.Split([Path.DirectorySeparatorChar,Path.AltDirectorySeparatorChar]).Select(Uri.EscapeDataString));
        return result+(split<0?"":url[split..]);
    }
}
