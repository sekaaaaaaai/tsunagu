from pathlib import Path

from django import forms
from PIL import Image, UnidentifiedImageError

from .models import FIELDS, MAX_IMAGE_PIXELS, MAX_IMAGE_SIZE, Card

IMAGE_EXTENSIONS = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp"}


class CardForm(forms.ModelForm):
    image = forms.FileField(label="名刺写真", required=False)
    remove_image = forms.BooleanField(label="登録済みの写真を削除", required=False)
    version = forms.IntegerField(min_value=1, required=False, widget=forms.HiddenInput)
    submission_id = forms.UUIDField(required=False, widget=forms.HiddenInput)

    class Meta:
        model = Card
        fields = [*FIELDS, "image"]
        widgets = {
            "met_on": forms.DateInput(format="%Y-%m-%d", attrs={"type": "date"}),
            "note": forms.Textarea(attrs={"rows": 4}),
            "email": forms.EmailInput(attrs={"inputmode": "email"}),
            "phone": forms.TextInput(attrs={"inputmode": "tel"}),
        }

    def clean_image(self):
        upload = self.files.get("image")
        if not upload:
            return self.instance.image
        if upload.size > MAX_IMAGE_SIZE:
            raise forms.ValidationError("写真は3MB以下にしてください。")
        try:
            with Image.open(upload) as picture:
                suffix = IMAGE_EXTENSIONS.get(picture.format)
                if not suffix or picture.width * picture.height > MAX_IMAGE_PIXELS:
                    raise ValueError
                picture.load()
        except (OSError, UnidentifiedImageError, ValueError, Image.DecompressionBombError):
            raise forms.ValidationError("有効なJPEG・PNG・WebP画像を選んでください。") from None
        upload.seek(0)
        upload.name = f"{Path(upload.name).stem}{suffix}"
        return upload

    def clean(self):
        cleaned = super().clean()
        if cleaned.get("remove_image") and not self.files.get("image"):
            cleaned["image"] = False
        return cleaned


class VersionForm(forms.Form):
    version = forms.IntegerField(min_value=1, widget=forms.HiddenInput)
