namespace Moji;

internal sealed partial class AppSettings
{
    // Older profiles only stored a destination folder. Infer the corresponding
    // action until the user makes an explicit choice in the new settings.
    public string? ImageAction { get; set; }
    public bool ApplyLocalImageRule { get; set; } = true;
    public bool ApplyRemoteImageRule { get; set; }
    public bool AllowYamlImageUpload { get; set; }
    public bool RelativeImagePaths { get; set; } = true;
    public bool DotImagePaths { get; set; }
    public bool EscapeImageUrls { get; set; }
    public string ImageUploadEndpoint { get; set; } = "";

    internal string EffectiveImageAction => ImageAction is "keep" or "current" or "assets" or "named" or "upload" or "custom"
        ? ImageAction : string.IsNullOrWhiteSpace(ImageFolder) || ImageFolder == "." ? "current" : "custom";
}
