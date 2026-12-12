namespace Moji;

internal sealed partial class PreferencesPage
{
    static readonly string[] ImageActions = ["keep", "current", "assets", "named", "upload", "custom"];
    readonly TextBox imageEndpoint = new() { AccessibleName = "图片上传接口" };

    Control BuildImagesSettings()
    {
        var form = FormPage();
        var path = new TableLayoutPanel { AutoSize = true, ColumnCount = 2, RowCount = 1, Dock = DockStyle.Top, Margin = Padding.Empty };
        path.ColumnStyles.Add(new(SizeType.Percent, 100));
        path.ColumnStyles.Add(new(SizeType.AutoSize));
        image.Text = settings.ImageFolder;
        image.Margin = new(0, 4, 8, 4);
        image.Leave += (_, _) => { if (ready) TrySave(); };
        image.KeyDown += (_, e) => { if (e.KeyData == Keys.Enter) { TrySave(); e.SuppressKeyPress = true; } };
        var browse = ActionButton("浏览…");
        browse.Click += (_, _) => {
            var directory = DocumentPathDialog.Pick(FindForm()!, palette, "选择图片保存目录", PathPurpose.Folder, image.Text);
            if (directory != null) { image.Text = directory; TrySave(); }
        };
        path.Controls.Add(image, 0, 0);
        path.Controls.Add(browse, 1, 0);

        imageEndpoint.Text = settings.ImageUploadEndpoint;
        imageEndpoint.Dock = DockStyle.Top;
        imageEndpoint.PlaceholderText = "https://…";
        imageEndpoint.Leave += (_, _) => { if (ready) TrySaveImageEndpoint(); };
        imageEndpoint.KeyDown += (_, e) => { if (e.KeyData == Keys.Enter) { TrySaveImageEndpoint(); e.SuppressKeyPress = true; } };
        var endpointLabel = Caption("图片上传接口");
        var endpointHelp = Hint("使用 multipart/form-data 的 file 字段上传。接口应返回图片网址，或包含 url 字段的 JSON。");
        var directoryLabel = Caption("本地图片保存目录");
        var prefix = Check("为相对路径添加 ./", settings.DotImagePaths, value => SavePreference(() => settings.DotImagePaths = value));
        prefix.Enabled = settings.RelativeImagePaths;
        void UpdateFields()
        {
            directoryLabel.Visible = path.Visible = folderNote.Visible = settings.EffectiveImageAction == "custom";
            endpointLabel.Visible = imageEndpoint.Visible = endpointHelp.Visible = settings.EffectiveImageAction == "upload" || settings.AllowYamlImageUpload;
        }
        var actions = Choice("插入图片时", ["无特殊操作", "复制图片到当前文件夹（./）", "复制图片到 ./assets 文件夹",
            "复制图片到 ./${filename}.assets 文件夹", "上传图片", "复制到指定路径"], Array.IndexOf(ImageActions, settings.EffectiveImageAction), i => {
                SavePreference(() => settings.ImageAction = ImageActions[i]); UpdateFields();
            });
        form.Group("插入图片时", actions, directoryLabel, path, folderNote,
            Check("对本地位置的图片应用上述规则", settings.ApplyLocalImageRule, value => SavePreference(() => settings.ApplyLocalImageRule = value)),
            Check("对网络位置的图片应用上述规则", settings.ApplyRemoteImageRule, value => SavePreference(() => settings.ApplyRemoteImageRule = value)),
            Check("允许根据 YAML 设置自动上传图片", settings.AllowYamlImageUpload, value => {
                SavePreference(() => settings.AllowYamlImageUpload = value); UpdateFields();
            }), endpointLabel, imageEndpoint, endpointHelp);
        form.Group("图片语法偏好", Check("优先使用相对路径", settings.RelativeImagePaths, value => {
                SavePreference(() => settings.RelativeImagePaths = value); prefix.Enabled = settings.RelativeImagePaths;
            }), prefix, Check("插入时自动转义图片 URL", settings.EscapeImageUrls, value => SavePreference(() => settings.EscapeImageUrls = value)));
        UpdateFields();
        return form;
    }

    bool TrySaveImageEndpoint()
    {
        // Switching away from uploads can hide a partially typed URL. Keep the
        // last saved value and let the user leave the page or resume it later.
        if (!imageEndpoint.Visible) return true;
        var endpoint = imageEndpoint.Text.Trim();
        if (endpoint == settings.ImageUploadEndpoint) return true;
        if (endpoint.Length != 0 && !ImageInsertion.IsWebUrl(endpoint, out _)) {
            feedback.Text = "上传接口需要填写完整的 HTTP 或 HTTPS 地址。";
            return false;
        }
        SavePreference(() => settings.ImageUploadEndpoint = endpoint);
        return settings.ImageUploadEndpoint == endpoint;
    }
}
