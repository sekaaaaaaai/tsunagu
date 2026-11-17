import unicodedata
import uuid
from pathlib import Path

from django.conf import settings
from django.db import models

MAX_CARDS = 3_000
MAX_IMAGE_SIZE = 3 * 1024 * 1024
MAX_IMAGE_PIXELS = 16_000_000
FIELDS = {
    "name": 80,
    "company": 120,
    "department": 80,
    "role": 80,
    "email": 160,
    "phone": 40,
    "met_on": 10,
    "tag": 40,
    "note": 2000,
}


def normalize(value):
    return "".join(unicodedata.normalize("NFKC", value).casefold().split())


def search_index(card):
    return normalize(" ".join(str(getattr(card, field) or "") for field in FIELDS))


def photo_path(card, filename):
    return f"cards/{card.owner_id}/{uuid.uuid4().hex}{Path(filename).suffix.lower()}"


class Card(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    name = models.CharField("氏名", max_length=FIELDS["name"])
    company = models.CharField("会社", max_length=FIELDS["company"], blank=True)
    department = models.CharField("部署", max_length=FIELDS["department"], blank=True)
    role = models.CharField("役職", max_length=FIELDS["role"], blank=True)
    email = models.EmailField("メール", max_length=FIELDS["email"], blank=True)
    phone = models.CharField("電話", max_length=FIELDS["phone"], blank=True)
    met_on = models.DateField("交換日", null=True, blank=True)
    tag = models.CharField("タグ", max_length=FIELDS["tag"], blank=True)
    note = models.TextField("メモ", max_length=FIELDS["note"], blank=True)
    favorite = models.BooleanField(default=False)
    image = models.ImageField("名刺写真", upload_to=photo_path, blank=True)
    search_text = models.TextField(editable=False)
    version = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        indexes = [
            models.Index(fields=["owner", "-created_at", "-id"]),
            models.Index(fields=["owner", "tag"]),
        ]

    def save(self, *args, **kwargs):
        self.search_text = search_index(self)
        if kwargs.get("update_fields") is not None:
            kwargs["update_fields"] = {*kwargs["update_fields"], "search_text"}
        super().save(*args, **kwargs)


class Draft(models.Model):
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    card = models.ForeignKey(Card, null=True, blank=True, on_delete=models.CASCADE)
    card_version = models.PositiveIntegerField(null=True)
    fields = models.JSONField()
    version = models.PositiveIntegerField(default=1)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner", "card"], name="tsunagu_draft_card"),
            models.UniqueConstraint(
                fields=["owner"], condition=models.Q(card__isnull=True), name="tsunagu_draft_new"
            ),
        ]
