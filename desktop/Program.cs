namespace Moji;

internal static class Program
{
    internal const string ProductName = "MarkdownEditor";
    [STAThread]
    static int Main(string[] args)
    {
        if (args is ["--register-md"])
        {
            try { MarkdownFileAssociation.RegisterForCurrentUser(); return 0; }
            catch (Exception e) when (MarkdownFileAssociation.IsShellError(e))
            {
                Console.Error.WriteLine(e.Message);
                return 1;
            }
        }
        ApplicationConfiguration.Initialize();
        Application.ThreadException += (_, e) => {
            var settings = AppSettings.Read();
            EditorDialog.Notice(Form.ActiveForm, EditorThemes.Get(settings.Theme, settings.NightMode), ProductName, e.Exception.Message);
        };
        using var icon = new Icon(typeof(Program), "MarkdownEditor.ico");
        Application.Run(new MainForm(args.FirstOrDefault()) { Icon = icon });
        return 0;
    }
}
