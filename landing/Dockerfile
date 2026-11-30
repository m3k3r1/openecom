FROM nginx:stable-alpine

COPY . /usr/share/nginx/html/
RUN rm /usr/share/nginx/html/Dockerfile /usr/share/nginx/html/analytics-config.js.template
COPY analytics-config.js.template /etc/nginx/templates/analytics-config.js.template

# The standard nginx entrypoint substitutes only these public configuration
# variables. No app, Vexqo or Stripe credentials belong in this container.
ENV NGINX_ENVSUBST_OUTPUT_DIR=/usr/share/nginx/html \
    NGINX_ENVSUBST_FILTER=^POSTHOG_

EXPOSE 80
