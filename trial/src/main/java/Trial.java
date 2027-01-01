import java.util.*;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.batch.BatchClient;
import software.amazon.awssdk.services.dynamodb.DynamoDbClient;
import software.amazon.awssdk.services.dynamodb.model.*;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.secretsmanager.SecretsManagerClient;
import software.amazon.awssdk.services.sns.SnsClient;
import software.amazon.awssdk.services.sqs.SqsClient;
import software.amazon.awssdk.services.sqs.model.QueueAttributeName;
import software.amazon.awssdk.services.ssm.SsmClient;

// Uses only the AWS_ environment variables, as an unchanged program would.
public class Trial {
  interface Step { Object run() throws Exception; }
  static int bad = 0;
  static void step(String name, Step s) {
    try { System.out.println("ok   " + name + ": " + s.run()); }
    catch (Throwable e) { bad++; Throwable c = e; while (c.getCause() != null) c = c.getCause(); System.out.println("FAIL " + name + ": " + e.getMessage() + " <- " + c); }
  }
  public static void main(String[] a) {
    String n = "trial" + System.currentTimeMillis();
    step("s3", () -> { try (S3Client c = S3Client.create()) { c.createBucket(b -> b.bucket(n)); c.putObject(b -> b.bucket(n).key("in/a.csv"), RequestBody.fromString("id\n1")); return c.getObjectAsBytes(b -> b.bucket(n).key("in/a.csv")).asUtf8String().length() + " bytes"; } });
    step("s3 path style", () -> { try (S3Client c = S3Client.builder().forcePathStyle(true).build()) { c.createBucket(b -> b.bucket(n + "p")); return c.listBuckets().buckets().size() + " buckets"; } });
    step("sqs", () -> { try (SqsClient c = SqsClient.create()) {
      String dead = c.createQueue(b -> b.queueName(n + "-dead")).queueUrl(), arn = c.getQueueAttributes(b -> b.queueUrl(dead).attributeNames(QueueAttributeName.QUEUE_ARN)).attributes().get(QueueAttributeName.QUEUE_ARN);
      String url = c.createQueue(b -> b.queueName(n).attributes(Map.of(QueueAttributeName.REDRIVE_POLICY, "{\"deadLetterTargetArn\":\"" + arn + "\",\"maxReceiveCount\":\"1\"}", QueueAttributeName.VISIBILITY_TIMEOUT, "0"))).queueUrl();
      c.sendMessage(b -> b.queueUrl(url).messageBody("hello"));
      int first = c.receiveMessage(b -> b.queueUrl(url)).messages().size(); c.receiveMessage(b -> b.queueUrl(url));
      return url + " received " + first + ", dead-letter " + c.receiveMessage(b -> b.queueUrl(dead).waitTimeSeconds(2)).messages().size(); } });
    step("dynamodb", () -> { try (DynamoDbClient c = DynamoDbClient.create()) {
      c.createTable(b -> b.tableName(n).billingMode(BillingMode.PAY_PER_REQUEST).keySchema(k -> k.attributeName("id").keyType(KeyType.HASH)).attributeDefinitions(d -> d.attributeName("id").attributeType(ScalarAttributeType.S)));
      c.putItem(b -> b.tableName(n).item(Map.of("id", AttributeValue.fromS("1"))));
      return c.query(b -> b.tableName(n).keyConditionExpression("id = :i").expressionAttributeValues(Map.of(":i", AttributeValue.fromS("1")))).count() + " item"; } });
    step("secrets", () -> { try (SecretsManagerClient c = SecretsManagerClient.create()) { c.createSecret(b -> b.name(n).secretString("made-up")); return c.getSecretValue(b -> b.secretId(n)).secretString(); } });
    step("ssm", () -> { try (SsmClient c = SsmClient.create()) { c.putParameter(b -> b.name("/" + n).value("v").type("SecureString")); return c.getParameter(b -> b.name("/" + n).withDecryption(true)).parameter().value(); } });
    step("sns", () -> { try (SnsClient c = SnsClient.create()) { String t = c.createTopic(b -> b.name(n)).topicArn(); return c.publish(b -> b.topicArn(t).message("x")).messageId().length() > 0; } });
    step("batch", () -> { try (BatchClient c = BatchClient.create()) { return c.describeJobQueues(b -> {}).jobQueues().size() + " queues"; } });
    System.out.println(bad + " failed"); System.exit(bad == 0 ? 0 : 1);
  }
}
