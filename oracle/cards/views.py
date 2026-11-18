import csv
import json
import logging
import re
import secrets
import unicodedata
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from django.conf import settings
from django.contrib import messages
from django.contrib.auth import get_user_model
from django.contrib.auth.decorators import login_required
from django.core.exceptions import ValidationError
from django.core.paginator import Paginator
from django.db import IntegrityError, transaction
from django.db.models import F, Q
from django.http import FileResponse, Http404, HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils import timezone
from django.utils.http import url_has_allowed_host_and_scheme
from django.views.decorators.http import require_http_methods, require_POST, require_safe

from .forms import CardForm, VersionForm
from .models import FIELDS, MAX_CARDS, Card, Draft, normalize
from .openai_card import CardAnalysisUnavailable, enhance_card_with_openai, read_card_with_openai

logger = logging.getLogger(__name__)
CONFLICT = "別の画面で更新されています。最新の内容を確認してください。"
PHOTO_TYPES = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}


def owner_cards(request):
    return Card.objects.filter(owner=request.user)


def lock_owner(request):
    return get_user_model().objects.select_for_update().only("pk").get(pk=request.user.pk)


def return_url(request):
    candidate = request.POST.get("next") or request.GET.get("next", "")
    list_url = reverse("card-list")
    if url_has_allowed_host_and_scheme(candidate, allowed_hosts=set()):
        path = urlsplit(candidate).path
        if path == list_url or path.startswith(list_url + "cards/"):
            return candidate
    return list_url


def delete_photo(storage, name):
    try:
        storage.delete(name)
    except OSError:
        logger.warning("Could not remove a private image from disk")


@login_required
@require_safe
def card_list(request):
    q = request.GET.get("q", "")[:120].strip().replace("\x00", "")
    tag = request.GET.get("tag", "")[:40].replace("\x00", "")
    favorite = request.GET.get("favorite") == "1"
    sort = request.GET.get("sort", "newest")
    orders = {
        "newest": ("-created_at", "-id"),
        "name": ("name", "id"),
        "company": ("company", "id"),
        "metOn": (F("met_on").desc(nulls_last=True), "-id"),
    }
    if sort not in orders:
        sort = "newest"
    owned = owner_cards(request)
    cards = owned.order_by(*orders[sort])
    for term in unicodedata.normalize("NFKC", q).split()[:5]:
        cards = cards.filter(search_text__contains=normalize(term))
    if tag:
        cards = cards.filter(tag=tag)
    if favorite:
        cards = cards.filter(favorite=True)
    page = Paginator(cards, 50).get_page(request.GET.get("page"))
    return render(
        request,
        "cards/list.html",
        {
            "pull_to_refresh": True,
            "cards": page.object_list,
            "page": page,
            "q": q,
            "tag_filter": tag,
            "favorite_filter": favorite,
            "sort": sort,
            "tags": owned.exclude(tag="").order_by("tag").values_list("tag", flat=True).distinct(),
            "total": owned.count(),
        },
    )


@login_required
@require_safe
def card_detail(request, pk):
    card = get_object_or_404(owner_cards(request), pk=pk)
    return render(
        request,
        "cards/card.html",
        {
            "pull_to_refresh": True,
            "card": card,
            "delete_form": VersionForm(initial={"version": card.version}),
            "return_url": return_url(request),
        },
    )


@login_required
@require_http_methods(["GET", "HEAD", "POST"])
def card_form(request, pk=None):
    card = get_object_or_404(owner_cards(request), pk=pk) if pk else None
    new_card = card or Card(owner=request.user)
    initial = {"version": card.version} if card else {"submission_id": new_card.pk}
    if not card and request.method == "GET":
        initial.update(request.session.pop("tsunagu_next_card", {}))
    form = CardForm(
        request.POST if request.method == "POST" else None,
        request.FILES if request.method == "POST" else None,
        instance=new_card,
        initial=initial,
    )
    context = {
        "card": card,
        "form": form,
        "return_url": return_url(request),
        "can_analyze": bool(settings.OPENAI_CARD_API_KEY_FILE),
    }
    if request.method != "POST" or not form.is_valid():
        return render(request, "cards/form.html", context)
    cleaned = form.cleaned_data
    duplicate_filter = Q()
    if cleaned["email"]:
        duplicate_filter |= Q(email__iexact=cleaned["email"])
    if cleaned["company"]:
        duplicate_filter |= Q(name=cleaned["name"], company=cleaned["company"])
    cards = owner_cards(request)
    if duplicate_filter and request.POST.get("confirm_duplicate") != "1":
        duplicates = list(cards.filter(duplicate_filter).exclude(pk=pk or cleaned["submission_id"])[:5])
        if duplicates:
            context["duplicates"] = duplicates
            context["duplicates_with_photo"] = bool(request.FILES.get("image"))
            return render(request, "cards/form.html", context)

    saved_image = None
    image_storage = Card._meta.get_field("image").storage
    try:
        with transaction.atomic():
            lock_owner(request)
            if card:
                saved = get_object_or_404(cards.select_for_update(), pk=pk)
                if cleaned["version"] != saved.version:
                    form.add_error(None, CONFLICT)
                    return render(request, "cards/form.html", context, status=409)
                saved.version += 1
            else:
                submission_id = cleaned["submission_id"]
                if not submission_id:
                    form.add_error(None, "登録画面を開き直してください。")
                    return render(request, "cards/form.html", context, status=400)
                existing = cards.filter(pk=submission_id).first()
                if existing:
                    return redirect("card-detail", pk=existing.pk)
                if cards.count() >= MAX_CARDS:
                    form.add_error(None, "保存上限の3,000件に達しました。")
                    return render(request, "cards/form.html", context, status=409)
                saved = Card(pk=submission_id, owner=request.user)
            for name in FIELDS:
                setattr(saved, name, cleaned[name])
            old_image = saved.image.name
            upload = request.FILES.get("image")
            if upload:
                saved.image.save(upload.name, upload, save=False)
                saved_image = saved.image.name
            elif cleaned["remove_image"]:
                saved.image = ""
            saved.save()
            if old_image and old_image != saved.image.name:
                transaction.on_commit(lambda: delete_photo(image_storage, old_image))
            draft_version = request.POST.get("draft_version", "")
            if re.fullmatch(r"[1-9][0-9]{0,9}", draft_version):
                version = int(draft_version)
                if version <= 2_147_483_647:
                    Draft.objects.filter(owner=request.user, card_id=pk, version=version).delete()
    except IntegrityError:
        if saved_image:
            delete_photo(image_storage, saved_image)
        form.add_error(None, "保存できませんでした。一覧を確認してやり直してください。")
        return render(request, "cards/form.html", context, status=409)
    except Exception:
        if saved_image:
            delete_photo(image_storage, saved_image)
        raise
    messages.success(request, "名刺を保存しました。")
    if request.POST.get("save_action") == "next":
        request.session["tsunagu_next_card"] = {
            "met_on": saved.met_on.isoformat() if saved.met_on else "",
            "tag": saved.tag,
        }
        return redirect(reverse("card-create", query={"next": context["return_url"]}))
    destination = reverse("card-detail", kwargs={"pk": saved.pk}, query={"next": context["return_url"]})
    return redirect(destination)


@require_POST
def card_analyze(request):
    return _card_photo_analysis(request, read_card_with_openai, result_key="fields")


@require_POST
def card_enhance(request):
    return _card_photo_analysis(request, enhance_card_with_openai)


def _card_photo_analysis(request, analyze, *, result_key=None):
    if not request.user.is_authenticated:
        return JsonResponse({"error": "ログインしてください。"}, status=401)
    if not settings.OPENAI_CARD_API_KEY_FILE:
        return JsonResponse({"error": "写真の読み取りは現在利用できません。"}, status=503)
    images = request.FILES.getlist("image")
    if len(images) != 1:
        return JsonResponse({"error": "名刺の写真を1枚選んでください。"}, status=400)
    try:
        result = analyze(images[0])
    except ValidationError as exc:
        return JsonResponse({"error": exc.messages[0]}, status=400)
    except CardAnalysisUnavailable as exc:
        return JsonResponse({"error": str(exc)}, status=503)
    return JsonResponse({result_key: result} if result_key else result)


@login_required
@require_http_methods(["GET", "HEAD", "POST"])
def card_delete(request, pk):
    card = get_object_or_404(owner_cards(request), pk=pk)
    form = VersionForm(request.POST if request.method == "POST" else None, initial={"version": card.version})
    context = {"card": card, "form": form, "return_url": return_url(request)}
    if request.method != "POST" or not form.is_valid():
        return render(request, "cards/delete.html", context)
    with transaction.atomic():
        locked = get_object_or_404(owner_cards(request).select_for_update(), pk=pk)
        if locked.version != form.cleaned_data["version"]:
            form.add_error(None, CONFLICT)
            return render(request, "cards/delete.html", context, status=409)
        storage, name = locked.image.storage, locked.image.name
        locked.delete()
        if name:
            transaction.on_commit(lambda: delete_photo(storage, name))
    messages.success(request, "名刺を削除しました。")
    return redirect(context["return_url"])


@login_required
@require_POST
def card_favorite(request, pk):
    cards = owner_cards(request)
    get_object_or_404(cards, pk=pk)
    form = VersionForm(request.POST)
    if form.is_valid() and cards.filter(pk=pk, version=form.cleaned_data["version"]).update(
        favorite=~F("favorite"), version=F("version") + 1, updated_at=timezone.now()
    ):
        return redirect(return_url(request))
    messages.error(request, CONFLICT)
    return redirect(return_url(request))


@login_required
@require_safe
def card_photo(request, pk):
    card = get_object_or_404(owner_cards(request), pk=pk)
    content_type = PHOTO_TYPES.get(Path(card.image.name or "").suffix.lower())
    if not content_type:
        raise Http404
    try:
        image = card.image.open("rb")
    except FileNotFoundError as exc:
        raise Http404 from exc
    response = FileResponse(image, content_type=content_type)
    response["Content-Security-Policy"] = "default-src 'none'; sandbox"
    return response


@login_required
@require_safe
def card_export(request):
    response = HttpResponse("\ufeff", content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = f'attachment; filename="tsunagu-{timezone.localdate()}.csv"'
    writer = csv.writer(response)
    writer.writerow(["氏名", "会社", "部署", "役職", "メール", "電話", "交換日", "タグ", "メモ", "お気に入り"])
    for card in owner_cards(request).order_by("-created_at").iterator():
        fields = [str(getattr(card, name) or "") for name in FIELDS]
        writer.writerow([("'" + value) if re.match(r"^[\s\x00-\x1f]*[=+@-]", value) else value for value in fields] + ["1" if card.favorite else "0"])
    return response


def draft_json(draft, card, status=200):
    available = draft and draft.card_id == (card.pk if card else None)
    if available and card:
        available = draft.card_version == card.version
    return JsonResponse(
        {"draft": {"version": draft.version, "fields": draft.fields} if available else None},
        status=status,
    )


@login_required
@require_http_methods(["GET", "PATCH", "DELETE"])
def card_draft(request):
    card = None
    card_id = request.GET.get("card", "")
    if card_id:
        try:
            card = get_object_or_404(owner_cards(request), pk=uuid.UUID(card_id))
        except ValueError as exc:
            raise Http404 from exc
    drafts = Draft.objects.filter(owner=request.user, card=card)
    if request.method == "GET":
        return draft_json(drafts.first(), card)
    if request.content_type != "application/json" or len(request.body) > 20_000:
        return JsonResponse({"error": "下書きの内容を確認してください。"}, status=400)
    try:
        data = json.loads(request.body)
        version = data["version"]
        if type(version) is not int or not 0 <= version <= 2_147_483_647:
            raise ValueError
        if request.method == "PATCH":
            fields = data["fields"]
            if not isinstance(fields, dict):
                raise ValueError
            fields = {name: fields.get(name, "") for name in FIELDS}
            if any(
                not isinstance(value, str) or len(value) > FIELDS[name] or "\x00" in value
                for name, value in fields.items()
            ):
                raise ValueError
    except (KeyError, TypeError, ValueError):
        return JsonResponse({"error": "下書きの内容を確認してください。"}, status=400)
    with transaction.atomic():
        lock_owner(request)
        if card:
            card = get_object_or_404(owner_cards(request), pk=card.pk)
        draft = drafts.first()
        matches = draft and draft.card_id == (card.pk if card else None)
        if matches and card:
            matches = draft.card_version == card.version
        if (draft.version if matches else 0) != version:
            return draft_json(draft, card, status=409)
        if request.method == "DELETE":
            if matches:
                draft.delete()
            return draft_json(None, card)
        if not draft:
            draft = Draft(owner=request.user, version=secrets.randbelow(1_000_000_000))
        draft.card = card
        draft.card_version = card.version if card else None
        draft.fields = fields
        draft.version += 1
        draft.save()
        return draft_json(draft, card)
