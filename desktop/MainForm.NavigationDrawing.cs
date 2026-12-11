using System.Globalization;

namespace Moji;

internal sealed partial class MainForm
{
    const TextFormatFlags RowText=TextFormatFlags.NoPrefix|TextFormatFlags.NoPadding|
                                  TextFormatFlags.PreserveGraphicsClipping;
    const TextFormatFlags OneLine=RowText|TextFormatFlags.SingleLine|TextFormatFlags.VerticalCenter|
                                  TextFormatFlags.EndEllipsis;
    Font cardTitle=null!,cardMeta=null!;
    int titleHeight,metaHeight,summaryLineHeight;
    bool dateOnSecondLine;

    void ConfigureNavigationList()
    {
        cardTitle=new Font(Font.FontFamily,Font.SizeInPoints+1F,FontStyle.Bold);
        cardMeta=new Font(Font.FontFamily,Math.Max(8F,Font.SizeInPoints-1F));
        listing.SizeChanged+=(_,_)=>SizeNavigationRows();
        listing.DpiChangedAfterParent+=(_,_)=>SizeNavigationRows();
        listing.DrawItem+=DrawNavigationItem;
        listing.Disposed+=(_,_)=>{cardTitle.Dispose();cardMeta.Dispose();};
        SizeNavigationRows();
    }

    int NavPx(int value)=>listing.LogicalToDeviceUnits(value);

    void SizeNavigationRows()
    {
        if(cardTitle==null || listing.IsDisposed)return;
        int dpi=listing.DeviceDpi;
        titleHeight=(int)Math.Ceiling(cardTitle.GetHeight(dpi))+NavPx(1);
        metaHeight=(int)Math.Ceiling(cardMeta.GetHeight(dpi))+NavPx(1);
        summaryLineHeight=(int)Math.Ceiling(listing.Font.GetHeight(dpi))+NavPx(1);
        dateOnSecondLine=listing.ClientSize.Width<NavPx(205);
        int cardHeight=NavPx(24)+titleHeight+summaryLineHeight*3+
            (dateOnSecondLine ? metaHeight+NavPx(2) : 0);
        // Native fixed-height list boxes allow at most 255 device pixels per item.
        int height=Math.Clamp(filesVisible?cardHeight:Math.Max(NavPx(30),summaryLineHeight+NavPx(6)),1,255);
        if(listing.ItemHeight!=height)listing.ItemHeight=height;
        listing.Invalidate();
    }

    void DrawNavigationItem(object? sender,DrawItemEventArgs e)
    {
        if(e.Index<0 || e.Index>=listing.Items.Count || listing.Items[e.Index] is not NavItem item)return;
        // During a tab change a native paint can arrive before the old items are replaced.
        if(filesVisible && item.FilePath!=null)
        {
            DrawFileCard(e,item);
            RequestFilePreview(e.Index);
        }
        else
        {
            bool selected=e.State.HasFlag(DrawItemState.Selected);
            using var background=new SolidBrush(selected?palette.Selected:palette.Panel);
            e.Graphics.FillRectangle(background,e.Bounds);
            int indent=NavPx(14+Math.Clamp(item.Level-1,0,5)*10);
            var text=new Rectangle(e.Bounds.X+indent,e.Bounds.Y,Math.Max(0,e.Bounds.Width-indent-NavPx(5)),e.Bounds.Height);
            TextRenderer.DrawText(e.Graphics,item.Text,listing.Font,text,selected?palette.Heading:palette.Text,OneLine);
        }
        if(e.State.HasFlag(DrawItemState.Focus) && !e.State.HasFlag(DrawItemState.NoFocusRect))
            e.DrawFocusRectangle();
    }

    void DrawFileCard(DrawItemEventArgs e,NavItem item)
    {
        bool current=string.Equals(item.FilePath,currentPath,StringComparison.OrdinalIgnoreCase);
        using var background=new SolidBrush(current?palette.Selected:palette.Panel);
        e.Graphics.FillRectangle(background,e.Bounds);
        using var divider=new Pen(palette.Border);
        e.Graphics.DrawLine(divider,e.Bounds.Left,e.Bounds.Bottom-1,e.Bounds.Right-1,e.Bounds.Bottom-1);

        int inset=NavPx(13),gap=NavPx(4);
        int left=e.Bounds.Left+inset,right=e.Bounds.Right-inset,top=e.Bounds.Top+NavPx(9);
        if(right<=left)return;
        string extension=Path.GetExtension(item.Text);
        string name=Path.GetFileNameWithoutExtension(item.Text);
        if(name.Length==0){name=item.Text;extension="";}
        string date=item.Modified?.ToString("yyyy/MM/dd",CultureInfo.InvariantCulture)??"";
        int dateWidth=Measure(e.Graphics,date,cardMeta);
        int titleRight=dateOnSecondLine || dateWidth==0?right:Math.Max(left,right-dateWidth-NavPx(8));
        int extensionWidth=Math.Min(Measure(e.Graphics,extension,cardMeta),Math.Max(0,(titleRight-left)/2));
        int nameWidth=Math.Min(Measure(e.Graphics,name,cardTitle),Math.Max(0,titleRight-left-extensionWidth));
        var stemBox=new Rectangle(left,top,nameWidth,titleHeight);
        TextRenderer.DrawText(e.Graphics,name,cardTitle,stemBox,palette.Heading,OneLine);
        if(extensionWidth>0)
        {
            var extBox=new Rectangle(stemBox.Right,top+titleHeight-metaHeight,extensionWidth,metaHeight);
            TextRenderer.DrawText(e.Graphics,extension,cardMeta,extBox,palette.Muted,OneLine);
        }
        if(date.Length!=0)
        {
            var dateBox=dateOnSecondLine
                ?new Rectangle(left,top+titleHeight+NavPx(2),right-left,metaHeight)
                :new Rectangle(right-dateWidth,top+titleHeight-metaHeight,dateWidth,metaHeight);
            TextRenderer.DrawText(e.Graphics,date,cardMeta,dateBox,palette.Muted,OneLine);
        }
        top+=titleHeight+gap+(dateOnSecondLine?metaHeight+NavPx(2):0);
        int height=Math.Min(summaryLineHeight*3,e.Bounds.Bottom-top-NavPx(5));
        if(height<=0 || string.IsNullOrWhiteSpace(item.Summary))return;
        var excerpt=new Rectangle(left,top,right-left,height);
        TextRenderer.DrawText(e.Graphics,item.Summary,listing.Font,excerpt,palette.Text,
            RowText|TextFormatFlags.WordBreak|TextFormatFlags.EndEllipsis|TextFormatFlags.TextBoxControl);
    }

    static int Measure(Graphics graphics,string text,Font font)=>text.Length==0?0:
        TextRenderer.MeasureText(graphics,text,font,Size.Empty,RowText|TextFormatFlags.SingleLine).Width;
}
