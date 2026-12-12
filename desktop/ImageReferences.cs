using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using Markdig;
using Markdig.Helpers;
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
        var definitions=new HashSet<LinkReferenceDefinition>();
        var doc=Markdown.Parse(text,Pipeline);
        foreach(var node in doc.Descendants()) {
            if(node is LinkInline {IsImage:true,Url:{Length:>0} url} link) {
                if(link.Reference is { } reference && !definitions.Add(reference))continue;
                if(!TryImagePath(text,link,url,out var span,out string path))continue;
                string? relocated=RelativeUrl(path,previousDirectory,nextDirectory);
                if(relocated!=null) edits[span]=relocated;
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

    // Markdig numbers reference destinations in a paragraph with continuation
    // indentation and quote markers stripped. Locate the URL in the original
    // text and verify its spelling before replacing any characters.
    static bool TryImagePath(string text,LinkInline link,string url,out (int Start,int Length) span,out string path)
    {
        span=default;
        path=url;
        int start=link.UrlSpan.Start, length=link.UrlSpan.Length;
        if(link.Reference is { } reference) {
            var source=new StringSlice(text,reference.Span.Start,text.Length-1);
            if(!LinkHelper.TryParseLabel(ref source,out _) || source.CurrentChar!=':')return false;
            start=source.Start+1;
            while(start<text.Length && text[start] is ' ' or '\t' or '\r' or '\n' or '>')start++;
        }
        if(start<0 || length<1 || start>text.Length-length)return false;
        if(text[start]=='<') {
            if(length<3 || text[start+length-1]!='>')return false;
            start++;
            length-=2;
        }
        string original=text.Substring(start,length);
        if(HtmlHelper.Unescape(original)!=url)return false;
        // Keep the source spelling of escaped punctuation, query and fragment.
        int split=url.IndexOfAny(['?','#']);
        if(split>=0) {
            path=url[..split];
            length=split;
            // Map the decoded offset back through Markdown escapes and entities
            // in the path only. A separator can itself be written as \# or &#35;.
            for(int i=0;i<length && length<=original.Length;i++) {
                if(original[i]=='\\' && i+1<original.Length && CharHelper.IsAsciiPunctuation(original[i+1])) {
                    i++;length++;
                } else if(original[i]=='&') {
                    int n=HtmlHelper.ScanEntity(new StringSlice(original,i,original.Length-1),out _,out _,out _);
                    if(n<1)continue;
                    length+=n-HtmlHelper.Unescape(original.Substring(i,n)).Length;
                    i+=n-1;
                }
            }
            if(length>original.Length || HtmlHelper.Unescape(original[..length])!=path)return false;
        }
        span=(start,length);
        return length>0;
    }

    static string? RelativeUrl(string url,string from,string to)
    {
        if(url.StartsWith('#') || url.StartsWith("//",StringComparison.Ordinal) ||
           Path.IsPathRooted(url) || Uri.TryCreate(url,UriKind.Absolute,out _))return null;
        int split=url.IndexOfAny(['?','#']);
        string path=Uri.UnescapeDataString(split<0?url:url[..split]);
        // A broken image URL must not prevent saving the rest of the document.
        if(path.Length==0 || Path.IsPathRooted(path))return null;
        try {
            string full=Path.GetFullPath(path,from);
            return LocalUrl(Path.GetRelativePath(to,full))+(split<0?"":url[split..]);
        } catch(Exception ex) when(ex is ArgumentException or PathTooLongException or NotSupportedException) {
            return null;
        }
    }

    // This takes a filesystem path, never an already-encoded URL. Uri(path)
    // can treat literal filename text such as "%20" or "%41" as URL escapes.
    internal static string LocalUrl(string path,bool escape=true)
    {
        string normalized=path.Replace('\\','/');
        if(normalized.StartsWith("//?/UNC/",StringComparison.OrdinalIgnoreCase))normalized="//"+normalized[8..];
        else if(normalized.StartsWith("//?/",StringComparison.Ordinal))normalized=normalized[4..];
        string[] parts=normalized.Split('/');
        bool unc=normalized.StartsWith("//",StringComparison.Ordinal);
        bool drive=!unc && Path.IsPathFullyQualified(normalized);
        // Keep the authority in file://server/share and the colon in file:///C:/.
        for(int i=unc ? 3 : drive ? 1 : 0;i<parts.Length;i++)
            parts[i]=escape ? Uri.EscapeDataString(parts[i]) : parts[i].Replace("%","%25").Replace("#","%23");
        return (unc ? "file:" : drive ? "file:///" : "")+string.Join("/",parts);
    }
}
