namespace Moji;

// Each group keeps its caption beside the fields on wide windows and above
// them on narrow ones. The inner table measures wrapped labels at the actual DPI.
internal sealed class PreferenceForm : Panel
{
    readonly Font captionFont;
    readonly TableLayoutPanel groups = Stack();
    readonly List<(TableLayoutPanel Row, Label Caption, TableLayoutPanel Fields)> rows = [];
    bool? compact;
    Size lastVisibleSize;
    int lastVisibleDpi;

    internal PreferenceForm(Font captionFont)
    {
        this.captionFont = captionFont;
        Dock = DockStyle.Fill;
        AutoScroll = true;
        groups.Dock = DockStyle.Top;
        Controls.Add(groups);
    }

    static TableLayoutPanel Stack()
    {
        var table = new TableLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            Margin = Padding.Empty, Padding = Padding.Empty, ColumnCount = 1, RowCount = 0 };
        table.ColumnStyles.Add(new(SizeType.Percent, 100));
        return table;
    }
    static void Append(TableLayoutPanel table, Control control)
    {
        table.RowStyles.Add(new(SizeType.AutoSize));
        table.Controls.Add(control, 0, table.RowCount++);
    }

    internal void Group(string label, params Control[] fields)
    {
        var row = new TableLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            Dock = DockStyle.Top, Margin = new Padding(0, 0, 6, 20) };
        var caption = new Label { Text = label, AutoSize = true, Dock = DockStyle.Fill,
            Font = captionFont, Margin = new(0, 4, 12, 5) };
        var stack = Stack();
        stack.Dock = DockStyle.Top;
        Control? previous = null;
        foreach (var field in fields)
        {
            field.Dock = DockStyle.Top;
            if (field is PreferenceChoice choice && choice.AccessibleName != label &&
                previous is not Label)
            {
                var sublabel = new Label { Text = choice.AccessibleName, AutoSize = true, Dock = DockStyle.Top,
                    Margin = new(0, 2, 0, 3) };
                Append(stack, sublabel);
                choice.VisibleChanged += (_, _) => { if (Visible) sublabel.Visible = choice.Visible; };
            }
            field.Margin = new Padding(0, 0, 0, 8);
            Append(stack, field);
            previous = field;
        }
        rows.Add((row, caption, stack));
        Configure(row, caption, stack, compact ?? true);
        Append(groups, row);
    }

    static void Configure(TableLayoutPanel row, Label caption, TableLayoutPanel fields, bool narrow)
    {
        row.SuspendLayout();
        row.ColumnCount = narrow ? 1 : 2;
        row.RowCount = narrow ? 2 : 1;
        row.ColumnStyles.Clear();
        if (!narrow) row.ColumnStyles.Add(new(SizeType.Percent, 27));
        row.ColumnStyles.Add(new(SizeType.Percent, narrow ? 100 : 73));
        if (!row.Controls.Contains(caption)) row.Controls.Add(caption, 0, 0);
        if (!row.Controls.Contains(fields)) row.Controls.Add(fields);
        row.SetCellPosition(fields, narrow ? new(0, 1) : new(1, 0));
        row.ResumeLayout(true);
    }

    protected override void OnSizeChanged(EventArgs e)
    {
        base.OnSizeChanged(e);
        bool narrow = ClientSize.Width < LogicalToDeviceUnits(540);
        if (compact == narrow) return;
        compact = narrow;
        groups.SuspendLayout();
        foreach (var (row, caption, fields) in rows) Configure(row, caption, fields, narrow);
        groups.ResumeLayout(true);
    }

    internal void ShowAt(Rectangle bounds) => SetPageVisible(true, bounds);

    protected override void SetVisibleCore(bool value) => SetPageVisible(value, Bounds);

    void SetPageVisible(bool value, Rectangle bounds)
    {
        // Hiding an ancestor propagates VisibleChanged through every field. The
        // nested autosizing tables otherwise remeasure the whole form per field.
        // A first visit or a resize still needs a full measurement at the new size.
        bool measure = value && (lastVisibleSize != bounds.Size || lastVisibleDpi != DeviceDpi);
        if (!value && Visible && IsHandleCreated) {
            lastVisibleSize = Size;
            lastVisibleDpi = DeviceDpi;
        }
        SuspendLayout();
        groups.SuspendLayout();
        foreach (var (row, _, fields) in rows) {
            row.SuspendLayout();
            fields.SuspendLayout();
        }
        try {
            if (value) Bounds = bounds;
            base.SetVisibleCore(value);
        }
        finally {
            foreach (var (row, _, fields) in rows) {
                fields.ResumeLayout(measure);
                row.ResumeLayout(measure);
            }
            groups.ResumeLayout(measure);
            ResumeLayout(measure);
        }
    }
}
