namespace Moji;

internal sealed partial class MainForm
{
    async Task CheckMarkdownAssociationOnFirstRun()
    {
        if (MarkdownFileAssociation.Disabled) return;
        try
        {
            await Task.Run(MarkdownFileAssociation.RegisterForCurrentUser);
            if (closing || IsDisposed || !MarkdownFileAssociation.ShouldOffer(settings.MarkdownAssociationChoice)) return;
            // Explorer can start several windows at once when opening a selection.
            using var prompt = new Mutex(false, @"Local\MarkdownEditor.MdAssociationPrompt");
            try { if (!prompt.WaitOne(0)) return; }
            catch (AbandonedMutexException) { /* A previous prompt was interrupted. */ }
            try
            {
                if (MarkdownFileAssociation.ShouldOffer(AppSettings.Read().MarkdownAssociationChoice))
                    MarkdownFileAssociation.Offer(settings, MarkdownFileAssociation.IsCurrentDefault(),
                        AskAboutMarkdownAssociation, MarkdownFileAssociation.OpenDefaultApps);
            }
            finally { prompt.ReleaseMutex(); }
        }
        catch (Exception e) when (MarkdownFileAssociation.IsShellError(e))
        {
            if (!closing && !IsDisposed) details.Text = "文件关联：" + e.Message;
        }
    }

    DialogResult AskAboutMarkdownAssociation()
    {
        return EditorDialog.Ask(this, palette, "默认打开程序",
            "将 MarkdownEditor 设为 .md 文件的默认打开程序？在 Windows 默认应用设置中确认后，双击文档即可打开。",
            ("前往设置", DialogResult.Yes), ("不用了", DialogResult.No), ("下次提醒", DialogResult.Cancel));
    }

    void ConfigureMarkdownAssociation()
    {
        try
        {
            MarkdownFileAssociation.RegisterForCurrentUser();
            MarkdownFileAssociation.OpenDefaultApps();
            settings.MarkdownAssociationChoice = "requested";
            settings.Write();
        }
        catch (Exception e) when (MarkdownFileAssociation.IsShellError(e))
        {
            EditorDialog.Notice(this, palette, "无法打开默认应用设置", e.Message);
        }
    }
}
