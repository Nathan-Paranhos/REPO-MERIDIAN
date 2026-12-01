FROM node:22-bookworm-slim AS analyzer
WORKDIR /deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY server/RepoMeridian.csproj server/
RUN dotnet restore server/RepoMeridian.csproj
COPY server/ server/
COPY fixtures/ fixtures/
COPY analyzer/ analyzer/
RUN dotnet publish server/RepoMeridian.csproj --no-restore -c Release -o /published

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app/server
COPY --from=analyzer /usr/local/bin/node /usr/local/bin/node
COPY --from=analyzer /deps/node_modules /app/server/node_modules
COPY --from=build /published/ ./
RUN install -d -m 700 -o app -g app /var/data
ENV ASPNETCORE_URLS=http://0.0.0.0:8080 \
    Meridian__RequireProxy=true \
    Meridian__Database=/var/data/meridian.db \
    Meridian__KeyDirectory=/var/data/keys \
    Meridian__LegacyClaimPath=/var/data/legacy-claim.txt
EXPOSE 8080
ENTRYPOINT ["/bin/sh", "-c", "chown app:app /var/data && chmod 700 /var/data && exec setpriv --reuid=app --regid=app --init-groups -- dotnet RepoMeridian.dll"]
