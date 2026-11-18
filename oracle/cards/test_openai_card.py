import base64
import json
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase, override_settings
from django.urls import reverse
from PIL import Image

from .models import Card, Draft


def photo():
    stream = BytesIO()
    picture = Image.new("RGB", (80, 40), "white")
    exif = picture.getexif()
    exif[274] = 6
    picture.save(stream, "JPEG", exif=exif)
    return SimpleUploadedFile("sample.jpg", stream.getvalue(), "image/jpeg")


@override_settings(
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    }
)
class CardAnalysisTests(TestCase):
    def setUp(self):
        files = TemporaryDirectory()
        self.addCleanup(files.cleanup)
        self.media = Path(files.name) / "media"
        key = Path(files.name) / "key"
        key.write_text("test-key", encoding="utf-8")
        self.enterContext(self.settings(MEDIA_ROOT=self.media, OPENAI_CARD_API_KEY_FILE=key))
        self.user = get_user_model().objects.create_user(username="card-analysis-test")
        self.client.force_login(self.user)
        self.url = reverse("card-analyze")

    def test_posts_an_image_with_strict_schema_and_returns_reviewable_fields(self):
        fields = {
            "name": "架空 太郎", "company": "見本商事", "department": "営業部",
            "role": "部長", "email": "taro@example.com", "phone": "",
        }
        data = {
            "status": "completed",
            "output": [{"type": "message", "content": [{"type": "output_text", "text": json.dumps(fields)}]}],
        }
        with patch("cards.openai_card.urlopen", return_value=BytesIO(json.dumps(data).encode())) as api:
            result = self.client.post(self.url, {"image": photo()})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json(), {"fields": fields})
        self.assertIn("no-store", result.headers["Cache-Control"])
        self.assertFalse(Card.objects.exists())
        self.assertFalse(Draft.objects.exists())
        self.assertFalse(self.media.exists())
        request = api.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.openai.com/v1/responses")
        self.assertEqual(request.headers["Authorization"], "Bearer test-key")
        payload = json.loads(request.data)
        self.assertEqual(payload["model"], "gpt-6-luna")
        self.assertIs(payload["store"], False)
        format_ = payload["text"]["format"]
        self.assertIs(format_["strict"], True)
        self.assertEqual(set(format_["schema"]["required"]), set(fields))
        content = next(part for part in payload["input"][0]["content"] if part["type"] == "input_image")
        self.assertTrue(content["image_url"].startswith("data:image/jpeg;base64,"))
        with Image.open(BytesIO(base64.b64decode(content["image_url"].split(",", 1)[1]))) as image:
            self.assertEqual(image.size, (40, 80))
            self.assertFalse(image.getexif())

    def test_cannot_analyze_without_login_or_csrf_token(self):
        with patch("cards.openai_card.urlopen") as api:
            self.assertEqual(Client().post(self.url, {"image": photo()}).status_code, 401)
            self.assertEqual(self.client.get(self.url).status_code, 405)
            csrf_client = Client(enforce_csrf_checks=True)
            csrf_client.force_login(self.user)
            self.assertEqual(csrf_client.post(self.url, {"image": photo()}).status_code, 403)
        api.assert_not_called()

    def test_invalid_photo_and_unavailable_api_return_safe_errors(self):
        with patch("cards.openai_card.urlopen") as api:
            invalid = SimpleUploadedFile("image.jpg", b"invalid file", "image/jpeg")
            self.assertEqual(self.client.post(self.url, {"image": invalid}).status_code, 400)
            self.assertEqual(self.client.post(self.url, {"image": [photo(), photo()]}).status_code, 400)
        api.assert_not_called()
        failure = HTTPError("https://api.openai.com/v1/responses", 401, "sensitive detail", {}, None)
        with patch("cards.openai_card.urlopen", side_effect=failure):
            response = self.client.post(self.url, {"image": photo()})
        self.assertEqual(response.status_code, 503)
        self.assertIn("error", response.json())
        self.assertNotContains(response, "sensitive detail", status_code=503)
        self.assertFalse(Card.objects.exists())

    @override_settings(OPENAI_CARD_API_KEY_FILE="")
    def test_feature_without_a_credential_leaves_manual_registration_available(self):
        self.assertEqual(self.client.post(self.url, {"image": photo()}).status_code, 503)
        response = self.client.get(reverse("card-create"))
        self.assertContains(response, "card-photo.js")
        self.assertNotContains(response, "data-card-camera")
