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

from .models import MAX_IMAGE_SIZE, Card, Draft


def photo():
    stream = BytesIO()
    picture = Image.new("RGB", (80, 40), "white")
    exif = picture.getexif()
    exif[274] = 6
    picture.save(stream, "JPEG", exif=exif)
    return SimpleUploadedFile("sample.jpg", stream.getvalue(), "image/jpeg")


def completed_response(data):
    return BytesIO(json.dumps({
        "status": "completed",
        "output": [{"type": "message", "content": [{"type": "output_text", "text": json.dumps(data)}]}],
    }).encode())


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
        with patch("cards.openai_card.urlopen", return_value=completed_response(fields)) as api:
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
        self.assertEqual(self.client.post(reverse("card-enhance"), {"image": photo()}).status_code, 503)
        response = self.client.get(reverse("card-create"))
        self.assertContains(response, "card-photo.js")
        self.assertNotContains(response, "data-card-camera")

    def test_enhance_returns_normalized_corners_and_levels_without_saving(self):
        corners = [
            {"x": 0.10, "y": 0.22},
            {"x": 0.87, "y": 0.18},
            {"x": 0.92, "y": 0.79},
            {"x": 0.08, "y": 0.82},
        ]
        advice = {"corners": corners, "brightness": 0.10, "contrast": 0.20, "sharpness": 0.25}
        with patch("cards.openai_card.urlopen", return_value=completed_response(advice)) as api:
            result = self.client.post(reverse("card-enhance"), {"image": photo()})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json(), advice)
        self.assertIn("no-store", result.headers["Cache-Control"])
        self.assertFalse(Card.objects.exists())
        self.assertFalse(Draft.objects.exists())
        self.assertFalse(self.media.exists())
        payload = json.loads(api.call_args.args[0].data)
        self.assertEqual(payload["model"], "gpt-6-luna")
        self.assertIs(payload["store"], False)
        format_ = payload["text"]["format"]
        self.assertIs(format_["strict"], True)
        self.assertEqual(set(format_["schema"]["required"]), set(advice))
        self.assertEqual(format_["schema"]["properties"]["corners"]["anyOf"][1], {"type": "null"})

    def test_enhance_drops_uncertain_or_invalid_geometry_and_uses_safe_levels(self):
        top_left = {"x": 0.1, "y": 0.2}
        top_right = {"x": 0.8, "y": 0.2}
        bottom_right = {"x": 0.8, "y": 0.8}
        bottom_left = {"x": 0.1, "y": 0.8}
        for corners in (
            None,
            [top_left, top_right, bottom_right],
            [top_left, bottom_right, top_right, bottom_left],
            [top_left, {"x": 1.2, "y": 0.2}, bottom_right, bottom_left],
        ):
            with self.subTest(corners=corners):
                advice = {"corners": corners, "brightness": -1, "contrast": 0.5, "sharpness": True}
                with patch("cards.openai_card.urlopen", return_value=completed_response(advice)):
                    result = self.client.post(reverse("card-enhance"), {"image": photo()})
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.json(), {"corners": None, "brightness": 0, "contrast": 0.5, "sharpness": 0})

    def test_enhance_rejects_unauthorized_or_multiple_or_oversized_uploads(self):
        url = reverse("card-enhance")
        csrf_client = Client(enforce_csrf_checks=True)
        csrf_client.force_login(self.user)
        oversized = SimpleUploadedFile("large.jpg", b"x" * (MAX_IMAGE_SIZE + 1), "image/jpeg")
        with patch("cards.openai_card.urlopen") as api:
            self.assertEqual(Client().post(url, {"image": photo()}).status_code, 401)
            self.assertEqual(self.client.get(url).status_code, 405)
            self.assertEqual(csrf_client.post(url, {"image": photo()}).status_code, 403)
            self.assertEqual(self.client.post(url, {"image": [photo(), photo()]}).status_code, 400)
            self.assertEqual(self.client.post(url, {"image": oversized}).status_code, 400)
        api.assert_not_called()
