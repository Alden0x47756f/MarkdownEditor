using System.Drawing.Printing;
using Microsoft.Web.WebView2.Core;

namespace Moji;

internal sealed record PrintSelection(string Printer, int Copies, bool Landscape, bool ToPdf)
{
    internal CoreWebView2PrintSettings Apply(CoreWebView2Environment environment)
    {
        var print = environment.CreatePrintSettings();
        print.ShouldPrintBackgrounds = true;
        print.ShouldPrintHeaderAndFooter = false;
        print.Orientation = Landscape ? CoreWebView2PrintOrientation.Landscape : CoreWebView2PrintOrientation.Portrait;
        if (!ToPdf) { print.PrinterName = Printer; print.Copies = Copies; }
        return print;
    }
}

internal sealed class PrinterDialog : EditorDialog
{
    readonly PreferenceChoice printer, orientation;
    readonly TextBox copies;
    readonly string[] devices;
    readonly Label error;
    PrintSelection? selection;
    PrinterDialog(Form owner, ThemePalette colors) : base(owner, "打印", colors, new Size(440, 258))
    {
        var defaults = new PrinterSettings();
        string[] installed = PrinterSettings.InstalledPrinters.Cast<string>().ToArray();
        // WebView2 cannot supply a file name to an interactive PDF driver.
        // Produce that output with the same renderer and our Save dialog.
        devices = installed.Where(name => !string.Equals(name, "Microsoft Print to PDF", StringComparison.OrdinalIgnoreCase)).ToArray();
        string[] labels = [..devices, "另存为 PDF"];
        int initial = Array.FindIndex(devices, name => string.Equals(name, defaults.PrinterName, StringComparison.OrdinalIgnoreCase));
        if (initial < 0) initial = devices.Length;
        printer = new PreferenceChoice("打印机", labels, initial) { Palette = colors, Dock = DockStyle.Fill };
        orientation = new PreferenceChoice("纸张方向", ["纵向", "横向"], 0) { Palette = colors, Dock = DockStyle.Fill };
        if (defaults.IsValid && defaults.DefaultPageSettings.Landscape) orientation.SelectedIndex = 1;
        copies = TextField("份数", "1");
        copies.Enabled = initial < devices.Length;
        printer.Changed += index => copies.Enabled = index < devices.Length;
        var grid = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 4 };
        grid.ColumnStyles.Add(new(SizeType.Absolute, 85)); grid.ColumnStyles.Add(new(SizeType.Percent, 100));
        int row = 0;
        foreach (var field in new Control[] { printer, copies, orientation }) {
            grid.RowStyles.Add(new(SizeType.Absolute, 38));
            grid.Controls.Add(new Label { Text = field.AccessibleName, TextAlign = ContentAlignment.MiddleLeft, Dock = DockStyle.Fill }, 0, row);
            grid.Controls.Add(field == copies ? FieldFrame(copies) : field, 1, row++);
        }
        error = new Label { ForeColor = colors.Muted, Dock = DockStyle.Fill, AutoEllipsis = true };
        grid.Controls.Add(error, 0, row); grid.SetColumnSpan(error, 2);
        Body.Controls.Add(grid);
        Action("打印", primary: true).Click += (_, _) => {
            bool pdf = printer.SelectedIndex == devices.Length;
            int count = 1;
            if (!pdf && (!int.TryParse(copies.Text, out count) || count is < 1 or > 999)) {
                error.Text = "份数须为 1 至 999 之间的整数。"; copies.Focus(); return;
            }
            selection = new(pdf ? "" : devices[printer.SelectedIndex], count, orientation.SelectedIndex == 1, pdf);
            DialogResult = DialogResult.OK;
        };
        Action("取消", DialogResult.Cancel);
        Shown += (_, _) => printer.Focus();
    }
    internal static PrintSelection? Pick(Form owner, ThemePalette colors)
    {
        using var dialog = new PrinterDialog(owner, colors);
        return dialog.ShowDialog(owner) == DialogResult.OK ? dialog.selection : null;
    }
}
