from django.contrib.auth import views as auth
from django.urls import path, reverse_lazy
from django.views.generic import TemplateView

from cards import views

urlpatterns = [
    path("", views.card_list, name="card-list"),
    path("accounts/login/", auth.LoginView.as_view(), name="login"),
    path(
        "accounts/password/",
        auth.PasswordChangeView.as_view(success_url=reverse_lazy("card-list")),
        name="password-change",
    ),
    path("accounts/logout/", auth.LogoutView.as_view(), name="logout"),
    path("cards/new/", views.card_form, name="card-create"),
    path("cards/analyze/", views.card_analyze, name="card-analyze"),
    path("cards/enhance/", views.card_enhance, name="card-enhance"),
    path("cards/<uuid:pk>/", views.card_detail, name="card-detail"),
    path("cards/<uuid:pk>/edit/", views.card_form, name="card-edit"),
    path("cards/<uuid:pk>/delete/", views.card_delete, name="card-delete"),
    path("cards/<uuid:pk>/image/", views.card_photo, name="card-photo"),
    path("cards/<uuid:pk>/favorite/", views.card_favorite, name="card-favorite"),
    path("draft/", views.card_draft, name="card-draft"),
    path("export/", views.card_export, name="card-export"),
    path(
        "manifest.webmanifest",
        TemplateView.as_view(
            template_name="manifest.webmanifest", content_type="application/manifest+json"
        ),
        name="manifest",
    ),
]
