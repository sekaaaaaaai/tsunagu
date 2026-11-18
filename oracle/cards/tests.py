import json
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.servers.basehttp import get_internal_wsgi_application
from django.test import Client, TestCase, override_settings
from django.urls import reverse
from PIL import Image

from .models import Card


def photo():
    stream = BytesIO()
    Image.new("RGB", (4, 4), "blue").save(stream, "PNG")
    return SimpleUploadedFile("sample.png", stream.getvalue(), content_type="image/png")


@override_settings(
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    }
)
class CardsTest(TestCase):
    @classmethod
    def setUpTestData(cls):
        users = get_user_model().objects
        cls.owner = users.create_user(username="owner")
        cls.other = users.create_user(username="other")

    def setUp(self):
        media = TemporaryDirectory()
        self.addCleanup(media.cleanup)
        self.media = Path(media.name)
        storage = self.settings(MEDIA_ROOT=media.name)
        storage.enable()
        self.addCleanup(storage.disable)
        self.client.force_login(self.owner)

    def submission(self):
        page = self.client.get(reverse("card-create"))
        self.assertContains(page, "新しい名刺を登録")
        return page.context["form"]["submission_id"].value()

    def test_create_search_image_and_retry(self):
        submission = self.submission()
        fields = {"name": "山田 太郎", "company": "ＡＢＣ社", "tag": "仕事", "submission_id": submission}
        response = self.client.post(reverse("card-create"), {**fields, "image": photo()})
        self.assertEqual(response.status_code, 302)
        card = Card.objects.get(pk=submission)
        self.assertEqual(card.owner, self.owner)
        self.assertContains(self.client.get(reverse("card-list"), {"q": "abc 山田"}), card.name)
        image_url = reverse("card-photo", args=[card.pk])
        response = self.client.get(image_url)
        self.addCleanup(response.close)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "image/png")
        self.assertIn("no-store", response["Cache-Control"])
        self.assertTrue(b"".join(response.streaming_content).startswith(b"\x89PNG"))
        self.assertEqual(self.client.post(reverse("card-create"), fields).status_code, 302)
        self.assertEqual(Card.objects.filter(owner=self.owner).count(), 1)
        self.client.force_login(self.other)
        self.assertNotContains(self.client.get(reverse("card-list")), card.name)
        self.assertEqual(self.client.get(reverse("card-detail", args=[card.pk])).status_code, 404)
        self.assertEqual(self.client.get(image_url).status_code, 404)
        self.assertEqual(self.client.post(reverse("card-favorite", args=[card.pk]), {"version": 1}).status_code, 404)

    def test_duplicate_confirmation_ignores_idempotent_retry(self):
        Card.objects.create(owner=self.owner, name="山田", company="見本商事")
        fields = {"name": "山田", "company": "見本商事", "submission_id": self.submission()}
        url = reverse("card-create")
        self.assertContains(self.client.post(url, fields), "登録済みの名刺かもしれません")
        self.assertEqual(Card.objects.count(), 1)
        self.assertEqual(self.client.post(url, {**fields, "confirm_duplicate": "1"}).status_code, 302)
        self.assertEqual(Card.objects.count(), 2)

    def test_versions_and_photo_cleanup(self):
        submission = self.submission()
        self.client.post(reverse("card-create"), {"name": "古い入力", "submission_id": submission, "image": photo()})
        card = Card.objects.get(pk=submission)
        original = self.media / card.image.name
        edit = reverse("card-edit", args=[card.pk])
        self.assertTrue(original.is_file())
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.client.post(edit, {"name": "更新", "version": 1, "image": photo()}).status_code, 302)
        card.refresh_from_db()
        self.assertFalse(original.exists())
        self.assertEqual(self.client.post(edit, {"name": "競合", "version": 1}).status_code, 409)
        self.assertEqual(self.client.post(reverse("card-favorite", args=[card.pk]), {"version": 2}).status_code, 302)
        card.refresh_from_db()
        self.assertTrue(card.favorite)
        self.assertEqual(card.name, "更新")
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.client.post(reverse("card-delete", args=[card.pk]), {"version": 3}).status_code, 302)
        self.assertFalse((self.media / card.image.name).exists())

    def test_draft_preserves_other_forms_and_detects_conflict(self):
        url = reverse("card-draft")
        card = Card.objects.create(owner=self.owner, name="見本")
        new_draft = self.client.patch(
            url, json.dumps({"version": 0, "fields": {"name": "新規"}}), content_type="application/json"
        )
        self.assertEqual(new_draft.status_code, 200)
        version = new_draft.json()["draft"]["version"]
        edit = self.client.patch(
            f"{url}?card={card.pk}", json.dumps({"version": 0, "fields": {"name": "編集中"}}),
            content_type="application/json",
        )
        self.assertEqual(edit.status_code, 200)
        self.assertEqual(self.client.get(url).json()["draft"]["version"], version)
        conflict = self.client.patch(
            url, json.dumps({"version": 0, "fields": {"name": "古いウィンドウ"}}), content_type="application/json"
        )
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.json()["draft"]["fields"]["name"], "新規")

    def test_requires_csrf_and_refuses_non_image(self):
        csrf_client = Client(enforce_csrf_checks=True)
        csrf_client.force_login(self.owner)
        self.assertEqual(csrf_client.post(reverse("card-create"), {"name": "確認"}).status_code, 403)
        fields = {
            "name": "確認", "submission_id": self.submission(),
            "image": SimpleUploadedFile("fake.png", b"not an image", content_type="image/png"),
        }
        self.assertContains(self.client.post(reverse("card-create"), fields), "有効なJPEG")
        self.assertFalse(Card.objects.exists())

    def test_password_change_render(self):
        self.assertEqual(self.client.get(reverse("password-change")).status_code, 200)

    def test_pull_to_refresh_only_on_browsing_pages(self):
        card = Card.objects.create(owner=self.owner, name="見本", favorite=True)
        for url in (
            reverse("card-list"),
            reverse("card-list", query={"favorite": "1", "q": "見本"}),
            reverse("card-detail", args=[card.pk]),
        ):
            response = self.client.get(url)
            self.assertContains(response, 'id="pull-to-refresh"')
            self.assertContains(response, "pull-to-refresh.js")
        for url in (
            reverse("card-create"),
            reverse("card-edit", args=[card.pk]),
            reverse("card-delete", args=[card.pk]),
            reverse("password-change"),
        ):
            self.assertNotContains(self.client.get(url), 'id="pull-to-refresh"')

    def test_wsgi_entrypoint(self):
        self.assertTrue(callable(get_internal_wsgi_application()))
